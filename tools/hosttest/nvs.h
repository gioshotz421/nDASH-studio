#pragma once
#include "esp_err.h"
#include <stddef.h>
typedef int nvs_handle_t;
#define NVS_READONLY 0
#define NVS_READWRITE 1
static inline esp_err_t nvs_open(const char *a, int b, nvs_handle_t *h) { (void)a; (void)h; return b == 1 ? 0 : -1; }
static inline esp_err_t nvs_get_blob(nvs_handle_t h, const char *k, void *b, size_t *l) { (void)h; (void)k; (void)b; (void)l; return -1; }
static inline esp_err_t nvs_set_blob(nvs_handle_t h, const char *k, const void *b, size_t l) { (void)h; (void)k; (void)b; (void)l; return 0; }
static inline esp_err_t nvs_commit(nvs_handle_t h) { (void)h; return 0; }
static inline esp_err_t nvs_erase_key(nvs_handle_t h, const char *k) { (void)h; (void)k; return 0; }
static inline void nvs_close(nvs_handle_t h) { (void)h; }
