#pragma once

// The CAN table used until a saved one exists (and after "reset to built-in"): the MegaSquirt MS3
// "Simplified Dash Broadcasting" frames, base ID 1512 (0x5E8), 500 kbit/s, 11-bit IDs, big-endian.
// "boost" is the field of "map" again (the display subtracts the atmosphere).
// The ECU sends temperatures in 0.1 deg F; they are converted to deg C here because nDASH keeps deg C
// internally (display.temp = "f" shows them as deg F). Speed arrives in 0.1 m/s and is stored in mph.
#define LND_CAN_MAP_DEFAULT_JSON \
    "{\"version\":1,\"entries\":[{\"signal\":\"rpm\",\"id\":\"0x5E8\",\"ext\":false,\"start\":23,\"len\":16,\"order\":\"motoro" \
    "la\",\"signed\":false,\"factor\":1,\"offset\":0,\"timeout\":2000},{\"signal\":\"map\",\"id\":\"0x5E8\",\"ext\":false,\"s" \
    "tart\":7,\"len\":16,\"order\":\"motorola\",\"signed\":true,\"factor\":0.1,\"offset\":0,\"timeout\":2000},{\"signal\":" \
    "\"boost\",\"id\":\"0x5E8\",\"ext\":false,\"start\":7,\"len\":16,\"order\":\"motorola\",\"signed\":true,\"factor\":0.1,\"o" \
    "ffset\":0,\"timeout\":2000},{\"signal\":\"coolant\",\"id\":\"0x5E8\",\"ext\":false,\"start\":39,\"len\":16,\"order\":\"m" \
    "otorola\",\"signed\":true,\"factor\":0.05555556,\"offset\":-17.77778,\"timeout\":2000},{\"signal\":\"tps\",\"id\":\"" \
    "0x5E8\",\"ext\":false,\"start\":55,\"len\":16,\"order\":\"motorola\",\"signed\":true,\"factor\":0.1,\"offset\":0,\"tim" \
    "eout\":2000},{\"signal\":\"pw\",\"id\":\"0x5E9\",\"ext\":false,\"start\":7,\"len\":16,\"order\":\"motorola\",\"signed\":f" \
    "alse,\"factor\":0.001,\"offset\":0,\"timeout\":2000},{\"signal\":\"iat\",\"id\":\"0x5E9\",\"ext\":false,\"start\":39,\"" \
    "len\":16,\"order\":\"motorola\",\"signed\":true,\"factor\":0.05555556,\"offset\":-17.77778,\"timeout\":2000},{\"si" \
    "gnal\":\"adv\",\"id\":\"0x5E9\",\"ext\":false,\"start\":55,\"len\":16,\"order\":\"motorola\",\"signed\":true,\"factor\":0" \
    ".1,\"offset\":0,\"timeout\":2000},{\"signal\":\"afr_target\",\"id\":\"0x5EA\",\"ext\":false,\"start\":7,\"len\":8,\"ord" \
    "er\":\"motorola\",\"signed\":false,\"factor\":0.1,\"offset\":0,\"timeout\":2000},{\"signal\":\"afr\",\"id\":\"0x5EA\",\"" \
    "ext\":false,\"start\":15,\"len\":8,\"order\":\"motorola\",\"signed\":false,\"factor\":0.1,\"offset\":0,\"timeout\":20" \
    "00},{\"signal\":\"ego\",\"id\":\"0x5EA\",\"ext\":false,\"start\":23,\"len\":16,\"order\":\"motorola\",\"signed\":true,\"f" \
    "actor\":0.1,\"offset\":0,\"timeout\":2000},{\"signal\":\"vbat\",\"id\":\"0x5EB\",\"ext\":false,\"start\":7,\"len\":16,\"" \
    "order\":\"motorola\",\"signed\":true,\"factor\":0.1,\"offset\":0,\"timeout\":2000},{\"signal\":\"knock\",\"id\":\"0x5E" \
    "B\",\"ext\":false,\"start\":55,\"len\":8,\"order\":\"motorola\",\"signed\":false,\"factor\":0.1,\"offset\":0,\"timeout" \
    "\":2000},{\"signal\":\"speed\",\"id\":\"0x5EC\",\"ext\":false,\"start\":7,\"len\":16,\"order\":\"motorola\",\"signed\":fa" \
    "lse,\"factor\":0.223694,\"offset\":0,\"timeout\":2000}]}"
