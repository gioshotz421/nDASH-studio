#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "can_map.h"
int main(void) {
  lnd_can_map_init();                       // built-in MS3 table
  lnd_can_map_t m; lnd_can_map_copy(&m);
  assert(m.count == 14);
  uint8_t ms3[8] = {0,0,0x11,0x94,0,0,0,0};
  for (int i = 0; i < m.count; i++) if (!strcmp(m.e[i].signal, "rpm")) assert(lnd_can_map_extract(&m.e[i], ms3) == 4500.0f);
  const char *holley = "{\"version\":1,\"entries\":["
    "{\"signal\":\"rpm\",\"id\":\"0x1E005000\",\"mask\":\"0x1FFFF800\",\"ext\":true,\"float\":true,\"start\":7,\"len\":32,\"order\":\"motorola\",\"factor\":1,\"offset\":0},"
    "{\"signal\":\"tps\",\"id\":\"0x1E075000\",\"mask\":\"0x1FFFF800\",\"ext\":true,\"float\":true,\"start\":7,\"len\":32,\"order\":\"motorola\"}]}";
  assert(lnd_can_map_apply_json(holley) == 0);
  lnd_can_map_copy(&m); assert(m.count == 2);
  float f = 3250.5f; uint32_t b; memcpy(&b, &f, 4);
  uint8_t fr[8] = {b >> 24, b >> 16, b >> 8, b, 0, 0, 0, 1};
  float v = lnd_can_map_extract(&m.e[0], fr); printf("rpm %f\n", v); assert(v == 3250.5f);
  assert(lnd_can_map_match(&m.e[0], 0x1E005000, true));           // serial 0
  assert(lnd_can_map_match(&m.e[0], 0x1E005000 | 0x7B, true));    // serial 123
  assert(lnd_can_map_match(&m.e[0], 0x1E005000 | 0x7FF, true));
  assert(!lnd_can_map_match(&m.e[0], 0x1E006000, true));          // another channel
  assert(!lnd_can_map_match(&m.e[0], 0x1E005000, false));         // 11-bit frame
  uint32_t nan = 0x7FC00000; uint8_t fn[8] = {nan >> 24, nan >> 16, nan >> 8, nan, 0,0,0,0};
  assert(lnd_can_map_extract(&m.e[0], fn) == 0.0f);               // NaN never reaches the gauges
  assert(lnd_can_map_apply_json("{\"entries\":[{\"signal\":\"x\",\"id\":1,\"len\":16,\"float\":true}]}") != 0);   // float must be 32 bits
  assert(lnd_can_map_apply_json("{\"entries\":[{\"signal\":\"x\",\"id\":1,\"mask\":\"0x7FFF\"}]}") != 0);          // mask wider than an 11-bit ID
  assert(lnd_can_map_apply_json("{\"entries\":[{\"signal\":\"x\",\"id\":1}]}") == 0);
  lnd_can_map_copy(&m); assert(lnd_can_map_match(&m.e[0], 1, false) && !lnd_can_map_match(&m.e[0], 2, false));   // no mask: exact
  printf("firmware can_map checks passed\n");
  return 0;
}
