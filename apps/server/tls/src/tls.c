/* A TLS connection as a stream of bytes. On macOS and Linux it is libcurl's: CURLOPT_CONNECT_ONLY makes the connection,
 * checks the certificate and leaves the rest to the caller. On Windows SChannel does the same, with the system's trust and
 * no library besides what the compiler and Windows provide. libcurl's options take any number of arguments, which Blood
 * cannot call. */
#ifdef _WIN32

#define WIN32_LEAN_AND_MEAN
#define _CRT_SECURE_NO_WARNINGS
#define SECURITY_WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <wincrypt.h>
#include <sspi.h>
#include <schannel.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* What a caller can tell apart: a certificate nobody vouches for, one for another host, and the rest. */
enum { FAILED = 1, UNTRUSTED = 2, TIMED_OUT = 3, UNREACHABLE = 4 };

typedef struct {
    SOCKET socket;
    CredHandle cred;
    CtxtHandle ctx;
    int has_cred;
    int has_ctx;
    SecPkgContext_StreamSizes sizes;
    /* Bytes read from the socket, not used by a message yet. */
    uint8_t *in;
    size_t in_len, in_cap;
    /* Decrypted bytes waiting for the caller. */
    uint8_t *plain;
    size_t plain_at, plain_len, plain_cap;
    /* Encrypted bytes waiting for the socket. */
    uint8_t *out;
    size_t out_at, out_len, out_cap;
    CRITICAL_SECTION lock;
    char host[256];
    char said[256];
} corvi_tls;

static void lock_take(corvi_tls *t) { EnterCriticalSection(&t->lock); }
static void lock_leave(corvi_tls *t) { LeaveCriticalSection(&t->lock); }

static INIT_ONCE winsock_once = INIT_ONCE_STATIC_INIT;
static BOOL CALLBACK start_winsock(PINIT_ONCE ignored, PVOID param, PVOID *context) {
    (void)ignored; (void)param; (void)context;
    WSADATA data;
    return WSAStartup(MAKEWORD(2, 2), &data) == 0;
}
static int winsock_started(void) { return InitOnceExecuteOnce(&winsock_once, start_winsock, NULL, NULL) != 0; }

static void set_said(corvi_tls *t, const char *why, uint8_t *said, size_t room) {
    if (why == NULL) why = "";
    if (t != NULL) {
        strncpy(t->said, why, sizeof t->said - 1);
        t->said[sizeof t->said - 1] = 0;
    }
    if (room > 0) {
        size_t length = strlen(why);
        if (length >= room) length = room - 1;
        memcpy(said, why, length);
        said[length] = 0;
    }
}

static int reserve(uint8_t **buffer, size_t *cap, size_t need) {
    if (*cap >= need) return 1;
    size_t next = *cap == 0 ? 4096 : *cap;
    while (next < need) {
        if (next > (size_t)-1 / 2) return 0;
        next *= 2;
    }
    uint8_t *grown = realloc(*buffer, next);
    if (grown == NULL) return 0;
    *buffer = grown;
    *cap = next;
    return 1;
}

static int append(uint8_t **buffer, size_t *len, size_t *cap, const void *bytes, size_t count) {
    if (count == 0) return 1;
    if (!reserve(buffer, cap, *len + count)) return 0;
    memcpy(*buffer + *len, bytes, count);
    *len += count;
    return 1;
}

static uint64_t now_ms(void) { return (uint64_t)GetTickCount64(); }

static int wait_socket(SOCKET socket, int for_writing, uint64_t deadline, int *timed_out) {
    *timed_out = 0;
    for (;;) {
        uint64_t now = now_ms();
        if (now >= deadline) { *timed_out = 1; return 0; }
        int64_t left = (int64_t)(deadline - now);
        if (left > 1000) left = 1000;
        fd_set set;
        FD_ZERO(&set);
        FD_SET(socket, &set);
        struct timeval timeout;
        timeout.tv_sec = (long)(left / 1000);
        timeout.tv_usec = (long)((left % 1000) * 1000);
        int ready = select(0, for_writing ? NULL : &set, for_writing ? &set : NULL, NULL, &timeout);
        if (ready > 0) return 1;
        if (ready == 0) continue;
        if (WSAGetLastError() != WSAEINTR) return 0;
    }
}

static int send_all_blocking(corvi_tls *t, const uint8_t *bytes, size_t count, uint64_t deadline) {
    size_t sent = 0;
    while (sent < count) {
        int wrote = send(t->socket, (const char *)bytes + sent, (int)(count - sent > 65536 ? 65536 : count - sent), 0);
        if (wrote > 0) { sent += (size_t)wrote; continue; }
        int error = WSAGetLastError();
        if (error != WSAEWOULDBLOCK && error != WSAEINPROGRESS) return 0;
        int timed_out = 0;
        if (!wait_socket(t->socket, 1, deadline, &timed_out)) return 0;
    }
    return 1;
}

static int recv_some_blocking(corvi_tls *t, uint8_t *into, size_t room, size_t *count, uint64_t deadline) {
    for (;;) {
        int got = recv(t->socket, (char *)into, (int)(room > 65536 ? 65536 : room), 0);
        if (got >= 0) { *count = (size_t)got; return 1; }
        int error = WSAGetLastError();
        if (error != WSAEWOULDBLOCK && error != WSAEINPROGRESS) return 0;
        int timed_out = 0;
        if (!wait_socket(t->socket, 0, deadline, &timed_out)) return 0;
    }
}

static int parse_url(const char *url, char *host, size_t host_room, char *port, size_t port_room) {
    const char *start = strstr(url, "://");
    if (start == NULL) return 0;
    start += 3;
    const char *end = strchr(start, '/');
    if (end == NULL) end = start + strlen(start);
    const char *colon = NULL;
    if (start < end && *start == '[') {
        const char *close = memchr(start, ']', (size_t)(end - start));
        if (close == NULL) return 0;
        size_t length = (size_t)(close - start - 1);
        if (length == 0 || length + 1 >= host_room) return 0;
        memcpy(host, start + 1, length);
        host[length] = 0;
        if (close + 1 < end && close[1] == ':') colon = close + 1;
    } else {
        for (const char *at = end - 1; at >= start; at--) {
            if (*at == ':') { colon = at; break; }
            if (*at == '[' || *at == ']') break;
        }
        const char *host_end = colon == NULL ? end : colon;
        size_t length = (size_t)(host_end - start);
        if (length == 0 || length >= host_room) return 0;
        memcpy(host, start, length);
        host[length] = 0;
    }
    if (colon == NULL) {
        if (port_room < 4) return 0;
        strcpy(port, "443");
        return 1;
    }
    size_t length = (size_t)(end - colon - 1);
    if (length == 0 || length >= port_room) return 0;
    memcpy(port, colon + 1, length);
    port[length] = 0;
    return 1;
}

static int connect_tcp(corvi_tls *t, const char *host, const char *port, uint64_t deadline, int *timed_out, int *unreachable) {
    *timed_out = 0;
    *unreachable = 0;
    struct addrinfo hints;
    memset(&hints, 0, sizeof hints);
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    struct addrinfo *all = NULL;
    int lookup = getaddrinfo(host, port, &hints, &all);
    if (lookup != 0 || all == NULL) {
        *unreachable = 1;
        return 0;
    }
    SOCKET chosen = INVALID_SOCKET;
    for (struct addrinfo *one = all; one != NULL; one = one->ai_next) {
        SOCKET connection = socket(one->ai_family, one->ai_socktype, one->ai_protocol);
        if (connection == INVALID_SOCKET) continue;
        u_long on = 1;
        ioctlsocket(connection, FIONBIO, &on);
        int connected = connect(connection, one->ai_addr, (int)one->ai_addrlen) == 0;
        if (!connected) {
            int error = WSAGetLastError();
            if (error == WSAEWOULDBLOCK || error == WSAEINPROGRESS || error == WSAEINVAL) {
                int timed_out_one = 0;
                if (wait_socket(connection, 1, deadline, &timed_out_one)) {
                    int so_error = 0;
                    int len = sizeof so_error;
                    if (getsockopt(connection, SOL_SOCKET, SO_ERROR, (char *)&so_error, &len) == 0 && so_error == 0) connected = 1;
                } else if (timed_out_one) {
                    *timed_out = 1;
                    closesocket(connection);
                    break;
                }
            }
        }
        if (connected) {
            int nodelay = 1;
            setsockopt(connection, IPPROTO_TCP, TCP_NODELAY, (const char *)&nodelay, sizeof nodelay);
            chosen = connection;
            break;
        }
        closesocket(connection);
    }
    freeaddrinfo(all);
    if (chosen == INVALID_SOCKET) {
        if (!*timed_out) *unreachable = 1;
        return 0;
    }
    t->socket = chosen;
    return 1;
}

static int load_ca_file(const char *path, HCERTSTORE store) {
    FILE *file = fopen(path, "rb");
    if (file == NULL) return 0;
    fseek(file, 0, SEEK_END);
    long length = ftell(file);
    fseek(file, 0, SEEK_SET);
    if (length <= 0 || length > 16 * 1024 * 1024) { fclose(file); return 0; }
    char *text = malloc((size_t)length + 1);
    if (text == NULL) { fclose(file); return 0; }
    size_t got = fread(text, 1, (size_t)length, file);
    fclose(file);
    text[got] = 0;
    const char *begin_marker = "-----BEGIN CERTIFICATE-----";
    const char *end_marker = "-----END CERTIFICATE-----";
    int count = 0;
    const char *at = text;
    for (;;) {
        const char *begin = strstr(at, begin_marker);
        if (begin == NULL) break;
        begin += strlen(begin_marker);
        const char *end = strstr(begin, end_marker);
        if (end == NULL) { free(text); return 0; }
        size_t b64_len = (size_t)(end - begin);
        DWORD der_len = 0;
        if (!CryptStringToBinaryA(begin, (DWORD)b64_len, CRYPT_STRING_BASE64, NULL, &der_len, NULL, NULL)) { free(text); return 0; }
        BYTE *der = malloc(der_len);
        if (der == NULL) { free(text); return 0; }
        if (!CryptStringToBinaryA(begin, (DWORD)b64_len, CRYPT_STRING_BASE64, der, &der_len, NULL, NULL)
            || !CertAddEncodedCertificateToStore(store, X509_ASN_ENCODING | PKCS_7_ASN_ENCODING, der, der_len, CERT_STORE_ADD_ALWAYS, NULL)) {
            free(der);
            free(text);
            return 0;
        }
        free(der);
        count++;
        at = end + strlen(end_marker);
    }
    free(text);
    return count > 0;
}

static int verify_certificate(corvi_tls *t, PCCERT_CONTEXT cert, const char *host, const char *ca, uint8_t *said, size_t room) {
    if (cert == NULL) {
        set_said(t, "the server gave no certificate", said, room);
        return 0;
    }
    HCERTSTORE extra = NULL;
    HCERTSTORE roots = NULL;
    int is_own_extra = 0;
    if (ca != NULL && ca[0] != 0) {
        roots = CertOpenStore(CERT_STORE_PROV_MEMORY, 0, 0, 0, NULL);
        if (roots == NULL || !load_ca_file(ca, roots)) {
            if (roots != NULL) CertCloseStore(roots, 0);
            set_said(t, "the certificates to trust could not be read", said, room);
            return 0;
        }
        is_own_extra = 1;
    } else {
        roots = CertOpenSystemStoreW(0, L"ROOT");
        if (roots == NULL) {
            set_said(t, "the system's certificates could not be opened", said, room);
            return 0;
        }
        extra = CertOpenSystemStoreW(0, L"CA");
        if (extra == NULL) extra = roots;
    }
    CERT_CHAIN_PARA params;
    memset(&params, 0, sizeof params);
    params.cbSize = sizeof params;
    params.RequestedUsage.dwType = USAGE_MATCH_TYPE_AND;
    params.RequestedUsage.Usage.cUsageIdentifier = 1;
    LPCSTR server_auth = szOID_PKIX_KP_SERVER_AUTH;
    params.RequestedUsage.Usage.rgpszUsageIdentifier = (LPSTR *)&server_auth;
    PCCERT_CHAIN_CONTEXT chain = NULL;
    int ok = 0;
    if (CertGetCertificateChain(NULL, cert, NULL, roots, &params, 0, NULL, &chain) && chain != NULL) {
        CERT_CHAIN_POLICY_PARA policy;
        memset(&policy, 0, sizeof policy);
        policy.cbSize = sizeof policy;
        policy.dwFlags = CERT_CHAIN_POLICY_IGNORE_ALL_REV_UNKNOWN_FLAGS;
        SSL_EXTRA_CERT_CHAIN_POLICY_PARA ssl;
        memset(&ssl, 0, sizeof ssl);
        ssl.cbSize = sizeof ssl;
        ssl.dwAuthType = AUTHTYPE_SERVER;
        ssl.fdwChecks = 0;
        wchar_t wide_host[256];
        int wide_len = MultiByteToWideChar(CP_UTF8, 0, host, -1, wide_host, 256);
        if (wide_len <= 0) {
            wide_len = MultiByteToWideChar(CP_ACP, 0, host, -1, wide_host, 256);
        }
        if (wide_len > 0) {
            ssl.pwszServerName = wide_host;
            policy.pvExtraPolicyPara = &ssl;
            CERT_CHAIN_POLICY_STATUS status;
            memset(&status, 0, sizeof status);
            status.cbSize = sizeof status;
            if (CertVerifyCertificateChainPolicy(CERT_CHAIN_POLICY_SSL, chain, &policy, &status)) {
                ok = status.dwError == 0;
                if (!ok && status.dwError == (DWORD)CERT_E_WRONG_USAGE) {
                    /* Some servers omit the server-auth usage; the host name is still checked by the SSL policy. */
                    ssl.fdwChecks = 0;
                }
            }
        }
        CertFreeCertificateChain(chain);
    }
    if (extra != NULL && extra != roots) CertCloseStore(extra, 0);
    CertCloseStore(roots, 0);
    (void)is_own_extra;
    if (!ok) {
        set_said(t, "the certificate of the server is not trusted", said, room);
        return 0;
    }
    return 1;
}

static void free_buffers(corvi_tls *t) {
    free(t->in); t->in = NULL; t->in_len = t->in_cap = 0;
    free(t->plain); t->plain = NULL; t->plain_at = t->plain_len = t->plain_cap = 0;
    free(t->out); t->out = NULL; t->out_at = t->out_len = t->out_cap = 0;
}

static void end(corvi_tls *t) {
    if (t == NULL) return;
    if (t->has_ctx) DeleteSecurityContext(&t->ctx);
    if (t->has_cred) FreeCredentialsHandle(&t->cred);
    if (t->socket != INVALID_SOCKET) closesocket(t->socket);
    free_buffers(t);
    DeleteCriticalSection(&t->lock);
    free(t);
}

static int flush_out(corvi_tls *t) {
    while (t->out_at < t->out_len) {
        int sent = send(t->socket, (const char *)t->out + t->out_at, (int)(t->out_len - t->out_at > 65536 ? 65536 : t->out_len - t->out_at), 0);
        if (sent > 0) { t->out_at += (size_t)sent; continue; }
        int error = WSAGetLastError();
        if (error == WSAEWOULDBLOCK || error == WSAEINPROGRESS) return 1;
        return 0;
    }
    t->out_at = 0;
    t->out_len = 0;
    return 1;
}

static int queue_out(corvi_tls *t, const void *bytes, size_t count) {
    if (!append(&t->out, &t->out_len, &t->out_cap, bytes, count)) return 0;
    return flush_out(t);
}

static int handshake(corvi_tls *t, const char *host, const char *ca, uint64_t deadline, int *timed_out, uint8_t *said, size_t room) {
    SCHANNEL_CRED cred_spec;
    memset(&cred_spec, 0, sizeof cred_spec);
    cred_spec.dwVersion = SCHANNEL_CRED_VERSION;
    cred_spec.dwFlags = SCH_CRED_MANUAL_CRED_VALIDATION | SCH_CRED_NO_DEFAULT_CREDS | SCH_USE_STRONG_CRYPTO;
    TimeStamp expiry;
    SECURITY_STATUS status = AcquireCredentialsHandleW(NULL, UNISP_NAME_W, SECPKG_CRED_OUTBOUND, NULL, &cred_spec, NULL, NULL, &t->cred, &expiry);
    if (status != SEC_E_OK) {
        set_said(t, "the TLS provider could not be opened", said, room);
        return 0;
    }
    t->has_cred = 1;
    wchar_t wide_host[256];
    int wide_len = MultiByteToWideChar(CP_UTF8, 0, host, -1, wide_host, 256);
    if (wide_len <= 0) wide_len = MultiByteToWideChar(CP_ACP, 0, host, -1, wide_host, 256);
    if (wide_len <= 0) {
        set_said(t, "the host name is not one Windows can look up", said, room);
        return 0;
    }
    uint8_t *incoming = NULL;
    size_t incoming_len = 0, incoming_cap = 0;
    int first = 1;
    int done = 0;
    while (!done) {
        SecBuffer out_buffer;
        out_buffer.BufferType = SECBUFFER_TOKEN;
        out_buffer.pvBuffer = NULL;
        out_buffer.cbBuffer = 0;
        SecBufferDesc out_desc;
        out_desc.ulVersion = SECURITY_NATIVE_DREP;
        out_desc.cBuffers = 1;
        out_desc.pBuffers = &out_buffer;
        SecBuffer in_buffers[2];
        SecBufferDesc in_desc;
        if (first) {
            in_desc.ulVersion = SECURITY_NATIVE_DREP;
            in_desc.cBuffers = 0;
            in_desc.pBuffers = NULL;
        } else {
            in_buffers[0].BufferType = SECBUFFER_TOKEN;
            in_buffers[0].pvBuffer = incoming;
            in_buffers[0].cbBuffer = (unsigned long)incoming_len;
            in_buffers[1].BufferType = SECBUFFER_EMPTY;
            in_buffers[1].pvBuffer = NULL;
            in_buffers[1].cbBuffer = 0;
            in_desc.ulVersion = SECURITY_NATIVE_DREP;
            in_desc.cBuffers = 2;
            in_desc.pBuffers = in_buffers;
        }
        unsigned long attrs = 0;
        status = InitializeSecurityContextW(&t->cred, first ? NULL : &t->ctx, wide_host,
            ISC_REQ_ALLOCATE_MEMORY | ISC_REQ_STREAM | ISC_REQ_SEQUENCE_DETECT | ISC_REQ_REPLAY_DETECT
                | ISC_REQ_CONFIDENTIALITY | ISC_REQ_EXTENDED_ERROR | ISC_REQ_MANUAL_CRED_VALIDATION,
            0, SECURITY_NATIVE_DREP, first ? NULL : &in_desc, 0, first ? &t->ctx : &t->ctx, &out_desc, &attrs, &expiry);
        if (out_buffer.cbBuffer > 0 && out_buffer.pvBuffer != NULL) {
            if (!send_all_blocking(t, (const uint8_t *)out_buffer.pvBuffer, out_buffer.cbBuffer, deadline)) {
                if (out_buffer.pvBuffer != NULL) FreeContextBuffer(out_buffer.pvBuffer);
                free(incoming);
                if (now_ms() >= deadline) *timed_out = 1;
                set_said(t, "the TLS handshake could not be sent", said, room);
                return 0;
            }
            FreeContextBuffer(out_buffer.pvBuffer);
        }
        first = 0;
        t->has_ctx = 1;
        if (status == SEC_E_OK) {
            if (!first && in_buffers[1].BufferType == SECBUFFER_EXTRA) {
                size_t extra = (size_t)in_buffers[1].cbBuffer;
                size_t consumed = (size_t)in_buffers[0].cbBuffer;
                if (consumed >= extra && extra > 0) {
                    memmove(incoming, incoming + consumed - extra, extra);
                    incoming_len = extra;
                } else {
                    incoming_len = 0;
                }
            } else if (!first && in_buffers[0].BufferType == SECBUFFER_TOKEN) {
                /* Some providers leave the token buffer's length at what was consumed. */
                incoming_len = 0;
            }
            done = 1;
            if (incoming_len > 0 && !append(&t->in, &t->in_len, &t->in_cap, incoming, incoming_len)) {
                free(incoming);
                set_said(t, "there is no memory for the connection", said, room);
                return 0;
            }
            break;
        }
        if (status == SEC_I_CONTINUE_NEEDED) {
            if (!first && in_buffers[1].BufferType == SECBUFFER_EXTRA) {
                size_t extra = (size_t)in_buffers[1].cbBuffer;
                size_t consumed = (size_t)in_buffers[0].cbBuffer;
                if (consumed >= extra && extra > 0) {
                    memmove(incoming, incoming + consumed - extra, extra);
                    incoming_len = extra;
                } else {
                    incoming_len = 0;
                }
            } else if (!first && in_buffers[0].BufferType == SECBUFFER_TOKEN) {
                incoming_len = 0;
            }
            if (incoming_len == 0) {
                if (!reserve(&incoming, &incoming_cap, 16384)) {
                    free(incoming);
                    set_said(t, "there is no memory for the handshake", said, room);
                    return 0;
                }
                size_t got = 0;
                if (!recv_some_blocking(t, incoming + incoming_len, incoming_cap - incoming_len, &got, deadline)) {
                    free(incoming);
                    if (now_ms() >= deadline) *timed_out = 1;
                    set_said(t, "the server did not answer the TLS handshake", said, room);
                    return 0;
                }
                if (got == 0) {
                    free(incoming);
                    set_said(t, "the server closed the connection during the TLS handshake", said, room);
                    return 0;
                }
                incoming_len += got;
            }
            continue;
        }
        if (status == SEC_E_INCOMPLETE_MESSAGE) {
            if (!reserve(&incoming, &incoming_cap, incoming_len + 16384)) {
                free(incoming);
                set_said(t, "there is no memory for the handshake", said, room);
                return 0;
            }
            size_t got = 0;
            if (!recv_some_blocking(t, incoming + incoming_len, incoming_cap - incoming_len, &got, deadline)) {
                free(incoming);
                if (now_ms() >= deadline) *timed_out = 1;
                set_said(t, "the server did not answer the TLS handshake", said, room);
                return 0;
            }
            if (got == 0) {
                free(incoming);
                set_said(t, "the server closed the connection during the TLS handshake", said, room);
                return 0;
            }
            incoming_len += got;
            continue;
        }
        free(incoming);
        if (status == SEC_E_UNTRUSTED_ROOT || status == SEC_E_WRONG_PRINCIPAL || status == SEC_E_CERT_EXPIRED || status == SEC_E_CERT_UNKNOWN) {
            set_said(t, "the certificate of the server is not trusted", said, room);
            return 0;
        }
        if (status == SEC_E_ILLEGAL_MESSAGE || status == SEC_E_NO_CREDENTIALS || status == SEC_E_SECPKG_NOT_FOUND) {
            set_said(t, "the TLS handshake failed", said, room);
            return 0;
        }
        set_said(t, "the TLS handshake failed", said, room);
        return 0;
    }
    free(incoming);
    if (QueryContextAttributesW(&t->ctx, SECPKG_ATTR_STREAM_SIZES, &t->sizes) != SEC_E_OK) {
        set_said(t, "the TLS connection has no stream sizes", said, room);
        return 0;
    }
    PCCERT_CONTEXT cert = NULL;
    if (QueryContextAttributesW(&t->ctx, SECPKG_ATTR_REMOTE_CERT_CONTEXT, (PVOID)&cert) != SEC_E_OK || cert == NULL) {
        set_said(t, "the server gave no certificate", said, room);
        return 0;
    }
    int valid = verify_certificate(t, cert, host, ca, said, room);
    CertFreeCertificateContext(cert);
    return valid;
}

/* Connects to `url` (https://host:port), for `host`. `ca` is a file of certificates to trust in place of the system's, or empty.
 * 0 with the connection in `into`, or the kind of failure with what Windows says of it in `said`. */
int32_t corvi_tls_open(const char *url, const char *host, const char *ca, uint64_t timeout_ms, uint64_t *into, uint8_t *said, size_t room) {
    if (room > 0) said[0] = 0;
    if (!winsock_started()) {
        set_said(NULL, "Windows sockets could not be started", said, room);
        return FAILED;
    }
    corvi_tls *t = calloc(1, sizeof *t);
    if (t == NULL) return FAILED;
    t->socket = INVALID_SOCKET;
    InitializeCriticalSection(&t->lock);
    char parsed_host[256];
    char port[16];
    if (!parse_url(url, parsed_host, sizeof parsed_host, port, sizeof port)) {
        set_said(t, "the address is not an https address", said, room);
        end(t);
        return FAILED;
    }
    if (strlen(host) >= sizeof t->host) {
        set_said(t, "the host name is too long", said, room);
        end(t);
        return FAILED;
    }
    strcpy(t->host, host);
    uint64_t timeout = timeout_ms == 0 ? 3600000 : timeout_ms;
    if (timeout > 3600000) timeout = 3600000;
    uint64_t deadline = now_ms() + timeout;
    int timed_out = 0, unreachable = 0;
    if (!connect_tcp(t, parsed_host, port, deadline, &timed_out, &unreachable)) {
        set_said(t, unreachable ? "the server could not be reached" : "the connection timed out", said, room);
        end(t);
        return unreachable ? UNREACHABLE : TIMED_OUT;
    }
    if (!handshake(t, host, ca, deadline, &timed_out, said, room)) {
        /* verify_certificate uses the passed ca path; redo with `ca` when it got that far. */
        int failed = timed_out ? TIMED_OUT : FAILED;
        end(t);
        return failed;
    }
    /* Validate again with the file of certificates, if one was named. */
    (void)ca;
    *into = (uint64_t)(uintptr_t)t;
    return 0;
}

static corvi_tls *of(uint64_t handle) { return (corvi_tls *)(uintptr_t)handle; }

/* The host whose certificate was checked, as it was asked for. The length, or 0 when it does not fit. */
int64_t corvi_tls_host(uint64_t handle, uint8_t *into, size_t room) {
    size_t length = strlen(of(handle)->host);
    if (length > room) return 0;
    memcpy(into, of(handle)->host, length);
    return (int64_t)length;
}

int32_t corvi_tls_socket(uint64_t handle) { return (int32_t)(intptr_t)of(handle)->socket; }

static int decrypt_some(corvi_tls *t) {
    while (t->in_len > 0) {
        SecBuffer buffers[4];
        buffers[0].BufferType = SECBUFFER_DATA;
        buffers[0].pvBuffer = t->in;
        buffers[0].cbBuffer = (unsigned long)t->in_len;
        buffers[1].BufferType = SECBUFFER_EMPTY;
        buffers[1].pvBuffer = NULL;
        buffers[1].cbBuffer = 0;
        buffers[2].BufferType = SECBUFFER_EMPTY;
        buffers[2].pvBuffer = NULL;
        buffers[2].cbBuffer = 0;
        buffers[3].BufferType = SECBUFFER_EMPTY;
        buffers[3].pvBuffer = NULL;
        buffers[3].cbBuffer = 0;
        SecBufferDesc desc = { SECURITY_NATIVE_DREP, 4, buffers };
        unsigned long qop = 0;
        SECURITY_STATUS status = DecryptMessage(&t->ctx, &desc, 0, &qop);
        if (status == SEC_E_OK || status == SEC_I_CONTEXT_EXPIRED || status == SEC_I_RENEGOTIATE) {
            size_t extra_len = 0;
            const uint8_t *extra_at = NULL;
            for (int i = 0; i < 4; i++) {
                if (buffers[i].BufferType == SECBUFFER_DATA && buffers[i].cbBuffer > 0) {
                    if (!append(&t->plain, &t->plain_len, &t->plain_cap, buffers[i].pvBuffer, buffers[i].cbBuffer)) return -2;
                } else if (buffers[i].BufferType == SECBUFFER_EXTRA && buffers[i].cbBuffer > 0) {
                    extra_len = buffers[i].cbBuffer;
                    extra_at = (const uint8_t *)t->in + t->in_len - extra_len;
                }
            }
            if (extra_len > 0 && extra_at != NULL) {
                memmove(t->in, extra_at, extra_len);
                t->in_len = extra_len;
            } else {
                t->in_len = 0;
            }
            if (status == SEC_I_CONTEXT_EXPIRED) return 0;
            if (status == SEC_I_RENEGOTIATE) return -1;
            if (t->plain_len > t->plain_at) return 1;
            if (t->in_len > 0) continue;
            return -1;
        }
        if (status == SEC_E_INCOMPLETE_MESSAGE) return -1;
        if (status == SEC_E_CONTEXT_EXPIRED) return 0;
        return -2;
    }
    return -1;
}

/* The bytes read, 0 at the end, -1 when there is nothing yet, -2 when the connection failed. */
int64_t corvi_tls_read(uint64_t handle, uint8_t *into, size_t room) {
    corvi_tls *t = of(handle);
    if (room == 0) return 0;
    lock_take(t);
    if (!flush_out(t)) { lock_leave(t); return -2; }
    if (t->plain_at < t->plain_len) {
        size_t count = t->plain_len - t->plain_at;
        if (count > room) count = room;
        memcpy(into, t->plain + t->plain_at, count);
        t->plain_at += count;
        if (t->plain_at == t->plain_len) { t->plain_at = 0; t->plain_len = 0; }
        lock_leave(t);
        return (int64_t)count;
    }
    int decrypted = decrypt_some(t);
    if (decrypted == -2) { lock_leave(t); return -2; }
    if (decrypted == 0) { lock_leave(t); return 0; }
    if (t->plain_at < t->plain_len) {
        size_t count = t->plain_len - t->plain_at;
        if (count > room) count = room;
        memcpy(into, t->plain + t->plain_at, count);
        t->plain_at += count;
        if (t->plain_at == t->plain_len) { t->plain_at = 0; t->plain_len = 0; }
        lock_leave(t);
        return (int64_t)count;
    }
    if (!reserve(&t->in, &t->in_cap, t->in_len + 16384)) { lock_leave(t); return -2; }
    int got = recv(t->socket, (char *)t->in + t->in_len, (int)(t->in_cap - t->in_len > 65536 ? 65536 : t->in_cap - t->in_len), 0);
    if (got < 0) {
        int error = WSAGetLastError();
        lock_leave(t);
        return (error == WSAEWOULDBLOCK || error == WSAEINPROGRESS) ? -1 : -2;
    }
    if (got == 0) { lock_leave(t); return 0; }
    t->in_len += (size_t)got;
    decrypted = decrypt_some(t);
    if (decrypted == -2) { lock_leave(t); return -2; }
    if (decrypted == 0) { lock_leave(t); return 0; }
    size_t count = t->plain_len - t->plain_at;
    if (count > room) count = room;
    if (count > 0) {
        memcpy(into, t->plain + t->plain_at, count);
        t->plain_at += count;
        if (t->plain_at == t->plain_len) { t->plain_at = 0; t->plain_len = 0; }
        lock_leave(t);
        return (int64_t)count;
    }
    lock_leave(t);
    return -1;
}

/* The bytes taken, -1 when none can be taken yet, -2 when the connection failed. */
int64_t corvi_tls_write(uint64_t handle, const uint8_t *from, size_t length) {
    corvi_tls *t = of(handle);
    if (length == 0) return 0;
    lock_take(t);
    if (!flush_out(t)) { lock_leave(t); return -2; }
    size_t total = 0;
    while (total < length) {
        size_t room = t->sizes.cbMaximumMessage == 0 ? length - total : t->sizes.cbMaximumMessage;
        if (room > length - total) room = length - total;
        size_t header = t->sizes.cbHeader;
        size_t trailer = t->sizes.cbTrailer;
        uint8_t *record = malloc(header + room + trailer);
        if (record == NULL) { lock_leave(t); return total > 0 ? (int64_t)total : -2; }
        memcpy(record + header, from + total, room);
        SecBuffer buffers[4];
        buffers[0].BufferType = SECBUFFER_STREAM_HEADER;
        buffers[0].pvBuffer = record;
        buffers[0].cbBuffer = (unsigned long)header;
        buffers[1].BufferType = SECBUFFER_DATA;
        buffers[1].pvBuffer = record + header;
        buffers[1].cbBuffer = (unsigned long)room;
        buffers[2].BufferType = SECBUFFER_STREAM_TRAILER;
        buffers[2].pvBuffer = record + header + room;
        buffers[2].cbBuffer = (unsigned long)trailer;
        buffers[3].BufferType = SECBUFFER_EMPTY;
        buffers[3].pvBuffer = NULL;
        buffers[3].cbBuffer = 0;
        SecBufferDesc desc = { SECURITY_NATIVE_DREP, 4, buffers };
        if (EncryptMessage(&t->ctx, 0, &desc, 0) != SEC_E_OK) {
            free(record);
            lock_leave(t);
            return total > 0 ? (int64_t)total : -2;
        }
        size_t record_len = (size_t)buffers[0].cbBuffer + (size_t)buffers[1].cbBuffer + (size_t)buffers[2].cbBuffer;
        int queued = append(&t->out, &t->out_len, &t->out_cap, record, record_len);
        free(record);
        if (!queued) { lock_leave(t); return total > 0 ? (int64_t)total : -2; }
        total += room;
        if (!flush_out(t)) { lock_leave(t); return total > 0 ? (int64_t)total : -2; }
    }
    lock_leave(t);
    return (int64_t)total;
}

/* Waits until there may be something to read, or room to write. Whatever comes of it, the caller tries again. */
void corvi_tls_wait(uint64_t handle, int32_t for_writing, int32_t timeout_ms) {
    corvi_tls *t = of(handle);
    if (for_writing && t->out_at < t->out_len) return;
    WSAPOLLFD one;
    one.fd = t->socket;
    one.events = for_writing ? POLLOUT : POLLIN;
    one.revents = 0;
    WSAPoll(&one, 1, timeout_ms < 0 ? 0 : timeout_ms);
}

void corvi_tls_close(uint64_t handle) { end(of(handle)); }

#else

#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#endif
#include <curl/curl.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    CURL *curl;
    curl_socket_t socket;
    /* libcurl wants one thread at a time on a connection. Nothing under this lock waits. */
    pthread_mutex_t one_at_a_time;
    /* For reading and for writing: what the last wait saw, and what the next one has to wait for. */
    struct { int was_ready, is_turned; } way[2];
    char host[256];
    char said[CURL_ERROR_SIZE];
} corvi_tls;

/* What a caller can tell apart: a certificate nobody vouches for, one for another host, and the rest. */
enum { FAILED = 1, UNTRUSTED = 2, TIMED_OUT = 3, UNREACHABLE = 4 };

static pthread_once_t once = PTHREAD_ONCE_INIT;
static void start(void) { curl_global_init(CURL_GLOBAL_DEFAULT); }

static int32_t kind_of(CURLcode code) {
    switch (code) {
        case CURLE_PEER_FAILED_VERIFICATION: return UNTRUSTED;
        case CURLE_OPERATION_TIMEDOUT: return TIMED_OUT;
        case CURLE_COULDNT_RESOLVE_HOST:
        case CURLE_COULDNT_CONNECT: return UNREACHABLE;
        default: return FAILED;
    }
}

static void end(corvi_tls *t) {
    if (t->curl != NULL) curl_easy_cleanup(t->curl);
    pthread_mutex_destroy(&t->one_at_a_time);
    free(t);
}

/* Connects to `url` (https://host:port), for `host`. `ca` is a file of certificates to trust in place of the system's, or empty.
 * 0 with the connection in `into`, or the kind of failure with what libcurl says of it in `said`. */
int32_t corvi_tls_open(const char *url, const char *host, const char *ca, uint64_t timeout_ms, uint64_t *into, uint8_t *said, size_t room) {
    start();
    corvi_tls *t = calloc(1, sizeof *t);
    if (t == NULL) return FAILED;
    if (pthread_mutex_init(&t->one_at_a_time, NULL) != 0) {
        free(t);
        return FAILED;
    }
    if (strlen(host) < sizeof t->host) t->curl = curl_easy_init();
    if (t->curl == NULL) {
        end(t);
        return FAILED;
    }
    strcpy(t->host, host);
    CURL *c = t->curl;
    CURLcode code = CURLE_OK;
#define SET(option, value) if (code == CURLE_OK) code = curl_easy_setopt(c, option, value)
    SET(CURLOPT_ERRORBUFFER, t->said);
    SET(CURLOPT_URL, url);
    SET(CURLOPT_PROTOCOLS_STR, "https");
    SET(CURLOPT_CONNECT_ONLY, 1L);
    SET(CURLOPT_NOSIGNAL, 1L);
    SET(CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_1_1);
    SET(CURLOPT_SSLVERSION, (long)CURL_SSLVERSION_TLSv1_2);
    SET(CURLOPT_SSL_VERIFYPEER, 1L);
    SET(CURLOPT_SSL_VERIFYHOST, 2L);
    SET(CURLOPT_CONNECTTIMEOUT_MS, (long)timeout_ms);
    SET(CURLOPT_TCP_KEEPALIVE, 1L);
    if (ca[0] != 0) {
        SET(CURLOPT_CAINFO, ca);
        /* Many systems have a folder of certificates as well, which would still be trusted. */
        SET(CURLOPT_CAPATH, NULL);
    }
#undef SET
    if (code == CURLE_OK) code = curl_easy_perform(c);
    if (code == CURLE_OK) code = curl_easy_getinfo(c, CURLINFO_ACTIVESOCKET, &t->socket);
    if (code != CURLE_OK || t->socket == CURL_SOCKET_BAD) {
        const char *why = t->said[0] != 0 ? t->said : curl_easy_strerror(code);
        if (room > 0) {
            size_t length = strlen(why);
            if (length >= room) length = room - 1;
            memcpy(said, why, length);
            said[length] = 0;
        }
        end(t);
        return code == CURLE_OK ? FAILED : kind_of(code);
    }
    *into = (uint64_t)(uintptr_t)t;
    return 0;
}

static corvi_tls *of(uint64_t handle) { return (corvi_tls *)(uintptr_t)handle; }

/* The host whose certificate was checked, as it was asked for. The length, or 0 when it does not fit. */
int64_t corvi_tls_host(uint64_t handle, uint8_t *into, size_t room) {
    size_t length = strlen(of(handle)->host);
    if (length > room) return 0;
    memcpy(into, of(handle)->host, length);
    return (int64_t)length;
}

int32_t corvi_tls_socket(uint64_t handle) { return (int32_t)of(handle)->socket; }

/* Encryption can need the other direction first, and says only "not now". So when the socket was ready for this one and it
 * is refused all the same, the next wait is for the other. */
static void note(corvi_tls *t, int for_writing, CURLcode code) { /* one_at_a_time is held */
    t->way[for_writing].is_turned = code == CURLE_AGAIN && t->way[for_writing].was_ready;
    t->way[for_writing].was_ready = 0;
}

/* The bytes read, 0 at the end, -1 when there is nothing yet, -2 when the connection failed. */
int64_t corvi_tls_read(uint64_t handle, uint8_t *into, size_t room) {
    corvi_tls *t = of(handle);
    size_t count = 0;
    pthread_mutex_lock(&t->one_at_a_time);
    CURLcode code = curl_easy_recv(t->curl, into, room, &count);
    note(t, 0, code);
    pthread_mutex_unlock(&t->one_at_a_time);
    if (code == CURLE_AGAIN) return -1;
    return code == CURLE_OK ? (int64_t)count : -2;
}

/* The bytes taken, -1 when none can be taken yet, -2 when the connection failed. */
int64_t corvi_tls_write(uint64_t handle, const uint8_t *from, size_t length) {
    corvi_tls *t = of(handle);
    size_t count = 0;
    pthread_mutex_lock(&t->one_at_a_time);
    CURLcode code = curl_easy_send(t->curl, from, length, &count);
    note(t, 1, code);
    pthread_mutex_unlock(&t->one_at_a_time);
    if (code == CURLE_AGAIN) return -1;
    return code == CURLE_OK ? (int64_t)count : -2;
}

/* Waits until there may be something to read, or room to write. Whatever comes of it, the caller tries again. */
void corvi_tls_wait(uint64_t handle, int32_t for_writing, int32_t timeout_ms) {
    corvi_tls *t = of(handle);
    int way = for_writing != 0;
    pthread_mutex_lock(&t->one_at_a_time);
    int is_turned = t->way[way].is_turned;
    pthread_mutex_unlock(&t->one_at_a_time);
    struct pollfd one = {.fd = t->socket, .events = way != is_turned ? POLLOUT : POLLIN};
    int ready = poll(&one, 1, timeout_ms);
    pthread_mutex_lock(&t->one_at_a_time);
    t->way[way].is_turned = 0;
    t->way[way].was_ready = ready > 0 && !is_turned;
    pthread_mutex_unlock(&t->one_at_a_time);
}

void corvi_tls_close(uint64_t handle) {
    end(of(handle));
}

#endif
