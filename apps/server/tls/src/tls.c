/* A TLS connection by libcurl, as a stream of bytes: CURLOPT_CONNECT_ONLY makes the connection, checks the certificate
 * and leaves the rest to the caller. libcurl's options take any number of arguments, which Blood cannot call. */
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define _CRT_SECURE_NO_WARNINGS
#define CURL_STATICLIB
#include <winsock2.h>
#include <windows.h>
#else
#define _POSIX_C_SOURCE 200809L
#include <poll.h>
#include <pthread.h>
#endif
#include <curl/curl.h>
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
typedef SRWLOCK gate;
static int gate_make(gate *g) { InitializeSRWLock(g); return 0; }
static void gate_take(gate *g) { AcquireSRWLockExclusive(g); }
static void gate_leave(gate *g) { ReleaseSRWLockExclusive(g); }
static void gate_end(gate *g) { (void)g; }
static int wait_on(curl_socket_t socket, int for_writing, int timeout_ms) {
    WSAPOLLFD one = {.fd = socket, .events = for_writing ? POLLOUT : POLLIN};
    return WSAPoll(&one, 1, timeout_ms);
}
static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
static BOOL CALLBACK start_now(PINIT_ONCE o, PVOID with, PVOID *made) {
    (void)o, (void)with, (void)made;
    return curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK;
}
static void start(void) { InitOnceExecuteOnce(&once, start_now, NULL, NULL); }
#else
typedef pthread_mutex_t gate;
static int gate_make(gate *g) { return pthread_mutex_init(g, NULL); }
static void gate_take(gate *g) { pthread_mutex_lock(g); }
static void gate_leave(gate *g) { pthread_mutex_unlock(g); }
static void gate_end(gate *g) { pthread_mutex_destroy(g); }
static int wait_on(curl_socket_t socket, int for_writing, int timeout_ms) {
    struct pollfd one = {.fd = socket, .events = for_writing ? POLLOUT : POLLIN};
    return poll(&one, 1, timeout_ms);
}
static pthread_once_t once = PTHREAD_ONCE_INIT;
static void start_now(void) { curl_global_init(CURL_GLOBAL_DEFAULT); }
static void start(void) { pthread_once(&once, start_now); }
#endif

typedef struct {
    CURL *curl;
    curl_socket_t socket;
    /* libcurl wants one thread at a time on a connection. Nothing under this lock waits. */
    gate one_at_a_time;
    /* For reading and for writing: what the last wait saw, and what the next one has to wait for. */
    struct { int was_ready, is_turned; } way[2];
    char host[256];
    char said[CURL_ERROR_SIZE];
} corvi_tls;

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

static void end(corvi_tls *t) {
    if (t->curl != NULL) curl_easy_cleanup(t->curl);
    gate_end(&t->one_at_a_time);
    free(t);
}

/* Connects to `url` (https://host:port), for `host`. `ca` is a file of certificates to trust in place of the system's, or empty.
 * 0 with the connection in `into`, or the kind of failure with what libcurl says of it in `said`. */
int32_t corvi_tls_open(const char *url, const char *host, const char *ca, uint64_t timeout_ms, uint64_t *into, uint8_t *said, size_t room) {
    start();
    corvi_tls *t = calloc(1, sizeof *t);
    if (t == NULL) return FAILED;
    if (gate_make(&t->one_at_a_time) != 0) {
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
#ifdef _WIN32
    /* Windows also asks whether a certificate was withdrawn. An answer that cannot be had, as behind a proxy, refuses nobody. */
    SET(CURLOPT_SSL_OPTIONS, (long)CURLSSLOPT_REVOKE_BEST_EFFORT);
#endif
    if (ca[0] != 0) {
        SET(CURLOPT_CAINFO, ca);
#ifndef _WIN32
        /* Many systems have a folder of certificates as well, which would still be trusted. Windows has none, and no such option. */
        SET(CURLOPT_CAPATH, NULL);
#endif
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
    gate_take(&t->one_at_a_time);
    CURLcode code = curl_easy_recv(t->curl, into, room, &count);
    note(t, 0, code);
    gate_leave(&t->one_at_a_time);
    if (code == CURLE_AGAIN) return -1;
    return code == CURLE_OK ? (int64_t)count : -2;
}

/* The bytes taken, -1 when none can be taken yet, -2 when the connection failed. */
int64_t corvi_tls_write(uint64_t handle, const uint8_t *from, size_t length) {
    corvi_tls *t = of(handle);
    size_t count = 0;
    gate_take(&t->one_at_a_time);
    CURLcode code = curl_easy_send(t->curl, from, length, &count);
    note(t, 1, code);
    gate_leave(&t->one_at_a_time);
    if (code == CURLE_AGAIN) return -1;
    return code == CURLE_OK ? (int64_t)count : -2;
}

/* Waits until there may be something to read, or room to write. Whatever comes of it, the caller tries again. */
void corvi_tls_wait(uint64_t handle, int32_t for_writing, int32_t timeout_ms) {
    corvi_tls *t = of(handle);
    int way = for_writing != 0;
    gate_take(&t->one_at_a_time);
    int is_turned = t->way[way].is_turned;
    gate_leave(&t->one_at_a_time);
    int ready = wait_on(t->socket, way != is_turned, timeout_ms);
    gate_take(&t->one_at_a_time);
    t->way[way].is_turned = 0;
    t->way[way].was_ready = ready > 0 && !is_turned;
    gate_leave(&t->one_at_a_time);
}

void corvi_tls_close(uint64_t handle) {
    end(of(handle));
}
