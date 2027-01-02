/* Waits until a child has ended, and leaves it to be reaped on POSIX: whoever asks for its status later still
 * gets it, and its pid is nobody else's until then. Blood cannot watch SIGCHLD. On Windows the child's handle
 * ends, and its status stays in the pty's own handle. */
#ifdef _WIN32
#include <windows.h>
#include <stdint.h>

/* 0 once `pid` has ended, or an errno. */
int32_t corvi_wait_exit(int32_t pid) {
    HANDLE process = OpenProcess(SYNCHRONIZE, FALSE, (DWORD)pid);
    if (process == NULL) {
        DWORD error = GetLastError();
        return error == ERROR_INVALID_PARAMETER ? 0 : (int32_t)error;
    }
    DWORD waited = WaitForSingleObject(process, INFINITE);
    DWORD error = waited == WAIT_OBJECT_0 ? 0 : GetLastError();
    CloseHandle(process);
    return (int32_t)error;
}
#else
#ifdef __linux__
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <stdint.h>
#include <sys/types.h>

#ifdef __APPLE__
#include <sys/event.h>
#include <unistd.h>
#else
#include <sys/wait.h>
#endif

/* 0 once `pid` has ended, or an errno. */
int32_t corvi_wait_exit(int32_t pid) {
#ifdef __APPLE__
    /* `waitid` with WNOWAIT is not reliable on macOS. */
    int queue = kqueue();
    if (queue < 0) return errno;
    struct kevent change, event;
    EV_SET(&change, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
    int found;
    do {
        found = kevent(queue, &change, 1, &event, 1, NULL);
    } while (found < 0 && errno == EINTR);
    int failed = found < 0 ? errno : (event.flags & EV_ERROR) ? (int)event.data : 0;
    close(queue);
    /* One that ended before it was watched is not found. */
    return failed == ESRCH ? 0 : failed;
#else
    siginfo_t info;
    while (waitid(P_PID, (id_t)pid, &info, WEXITED | WNOWAIT) < 0) {
        if (errno != EINTR) return errno;
    }
    return 0;
#endif
}
#endif
