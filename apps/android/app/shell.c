// The way out of the Blood app: a command for the Java shell, handed to `Shell.fromApp`. The way in
// is `BloodView.postEvent`.
#include <jni.h>
#include <stddef.h>
#include <stdint.h>

static JavaVM *g_vm;
static jclass g_shell;
static jmethodID g_from_app;

int32_t corvi_shell_register(uint64_t java_vm) {
    JavaVM *vm = (JavaVM *)(uintptr_t)java_vm;
    JNIEnv *env = NULL;
    if ((*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
    jclass shell = (*env)->FindClass(env, "nl/wwbakker/corvi/Shell");
    if (!shell) return JNI_ERR;
    jmethodID from_app = (*env)->GetStaticMethodID(env, shell, "fromApp", "(I[B)V");
    if (!from_app) return JNI_ERR;
    g_shell = (*env)->NewGlobalRef(env, shell);
    if (!g_shell) return JNI_ERR;
    g_vm = vm;
    g_from_app = from_app;
    return JNI_VERSION_1_6;
}

// Called on the view's render thread, which Java started, so the thread is attached already.
void corvi_shell_send(uint32_t kind, const uint8_t *data, size_t len) {
    JNIEnv *env = NULL;
    if (!g_vm || len > INT32_MAX) return;
    if ((*g_vm)->GetEnv(g_vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return;
    jbyteArray bytes = (*env)->NewByteArray(env, (jsize)len);
    if (!bytes) {
        (*env)->ExceptionClear(env);
        return;
    }
    if (len) (*env)->SetByteArrayRegion(env, bytes, 0, (jsize)len, (const jbyte *)data);
    (*env)->CallStaticVoidMethod(env, g_shell, g_from_app, (jint)kind, bytes);
    // `fromApp` only posts, but a pending exception would end the next call on this thread.
    if ((*env)->ExceptionCheck(env)) {
        (*env)->ExceptionDescribe(env);
        (*env)->ExceptionClear(env);
    }
    (*env)->DeleteLocalRef(env, bytes);
}
