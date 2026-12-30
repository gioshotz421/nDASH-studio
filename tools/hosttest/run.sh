#!/bin/sh
# Builds common/config/can_map.c on this computer with stand-ins for the ESP-IDF parts and runs its checks.
# Needs gcc and the cJSON sources: CJSON_DIR=/path/to/cJSON tools/hosttest/run.sh
set -e
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
: "${CJSON_DIR:?set CJSON_DIR to a folder with cJSON.c and cJSON.h}"
gcc -Wall -Wextra -O1 -I"$here" -I"$root/common/config" -I"$CJSON_DIR" -o /tmp/test_can_map \
  "$here/test_can_map.c" "$root/common/config/can_map.c" "$CJSON_DIR/cJSON.c" -lm
/tmp/test_can_map

# the odometer maths (tasks/sensors/odometer.c)
gcc -Wall -Wextra -O1 -I"$here" -I"$root/tasks/sensors" -I"$root/common/signals" -o /tmp/test_odo \
  "$here/test_odo.c" "$root/tasks/sensors/odometer.c" -lm
/tmp/test_odo
