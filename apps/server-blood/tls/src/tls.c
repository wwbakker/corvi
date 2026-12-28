/* A TLS connection by libcurl, as a stream of bytes: CURLOPT_CONNECT_ONLY makes the connection, checks the certificate
 * and leaves the rest to the caller. libcurl's options take any number of arguments, which Blood cannot call. */
#define _POSIX_C_SOURCE 200809L
#include <curl/curl.h>
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    CURL *curl;
    curl_socket_t socket;
    char host[256];
    char said[CURL_ERROR_SIZE];
} corvi_tls;

static pthread_once_t once = PTHREAD_ONCE_INIT;
static void start(void) { curl_global_init(CURL_GLOBAL_DEFAULT); }

/* What a caller can tell apart: a certificate nobody vouches for, one for another host, and the rest. */
enum { FAILED = 1, UNTRUSTED = 2, TIMED_OUT = 3, UNREACHABLE = 4 };

static int32_t kind_of(CURLcode code) {
    switch (code) {
        case CURLE_PEER_FAILED_VERIFICATION: return UNTRUSTED;
        case CURLE_OPERATION_TIMEDOUT: return TIMED_OUT;
        case CURLE_COULDNT_RESOLVE_HOST:
        case CURLE_COULDNT_CONNECT: return UNREACHABLE;
        default: return FAILED;
    }
}

/* Connects to `url` (https://host:port), for `host`. `ca` is a file of certificates to trust in place of the system's, or empty.
 * 0 with the connection in `into`, or the kind of failure with what libcurl says of it in `said`. */
int32_t corvi_tls_open(const char *url, const char *host, const char *ca, uint64_t timeout_ms, uint64_t *into, uint8_t *said, size_t room) {
    pthread_once(&once, start);
    corvi_tls *t = calloc(1, sizeof *t);
    if (t == NULL) return FAILED;
    if (strlen(host) >= sizeof t->host) {
        free(t);
        return FAILED;
    }
    strcpy(t->host, host);
    t->curl = curl_easy_init();
    if (t->curl == NULL) {
        free(t);
        return FAILED;
    }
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
    if (ca[0] != 0) SET(CURLOPT_CAINFO, ca);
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
        curl_easy_cleanup(c);
        free(t);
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

/* The bytes read, 0 at the end, -1 when there is nothing yet, -2 when the connection failed. */
int64_t corvi_tls_read(uint64_t handle, uint8_t *into, size_t room) {
    size_t count = 0;
    CURLcode code = curl_easy_recv(of(handle)->curl, into, room, &count);
    if (code == CURLE_AGAIN) return -1;
    return code == CURLE_OK ? (int64_t)count : -2;
}

/* The bytes taken, -1 when none can be taken yet, -2 when the connection failed. */
int64_t corvi_tls_write(uint64_t handle, const uint8_t *from, size_t length) {
    size_t count = 0;
    CURLcode code = curl_easy_send(of(handle)->curl, from, length, &count);
    if (code == CURLE_AGAIN) return -1;
    return code == CURLE_OK ? (int64_t)count : -2;
}

/* Waits until there may be something to read, or room to write. Whatever comes of it, the caller tries again. */
void corvi_tls_wait(uint64_t handle, int32_t for_writing, int32_t timeout_ms) {
    struct pollfd one = {.fd = of(handle)->socket, .events = for_writing ? POLLOUT : POLLIN};
    (void)poll(&one, 1, timeout_ms);
}

void corvi_tls_close(uint64_t handle) {
    curl_easy_cleanup(of(handle)->curl);
    free(of(handle));
}
