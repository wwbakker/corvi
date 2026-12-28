/* whisper.cpp takes its settings as structs with fields that change with its version, so C fills them in. */
#include <limits.h>
#include <stdint.h>
#include <string.h>
#include <whisper.h>

static void quiet(enum ggml_log_level level, const char *text, void *data) {
    (void)level;
    (void)text;
    (void)data;
}

/* The model in a file, or 0. */
uint64_t corvi_speech_load(const char *path) {
    whisper_log_set(quiet, NULL);
    ggml_log_set(quiet, NULL);
    struct whisper_context_params params = whisper_context_default_params();
    /* On a processor it takes a quarter longer, and hears a little less well. */
    params.flash_attn = false;
    return (uint64_t)(uintptr_t)whisper_init_from_file_with_params(path, params);
}

/* Turns sound into text. How many parts it has, or below 0 when it failed. A model for English alone knows no other
 * language; the others hear which one it is. */
int32_t corvi_speech_hear(uint64_t model, const float *sound, size_t count, int32_t threads) {
    if (count > INT_MAX) return -1;
    struct whisper_context *context = (struct whisper_context *)(uintptr_t)model;
    struct whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.greedy.best_of = 1;
    params.n_threads = threads;
    params.no_context = true;
    params.print_special = false;
    params.print_progress = false;
    params.print_realtime = false;
    params.print_timestamps = false;
    params.language = whisper_is_multilingual(context) ? "auto" : "en";
    if (whisper_full(context, params, sound, (int)count) != 0) return -1;
    return whisper_full_n_segments(context);
}

/* One part of the text. Its length; when that is more than `room`, nothing is written. */
int64_t corvi_speech_text(uint64_t model, int32_t part, uint8_t *into, size_t room) {
    const char *text = whisper_full_get_segment_text((struct whisper_context *)(uintptr_t)model, part);
    size_t length = strlen(text);
    if (length <= room) memcpy(into, text, length);
    return (int64_t)length;
}

void corvi_speech_free(uint64_t model) { whisper_free((struct whisper_context *)(uintptr_t)model); }
