#pragma once
#include <pebble.h>

#if defined(PBL_SPEAKER)
bool voice_reply_start(uint32_t request_id, uint32_t size, uint8_t volume);
void voice_reply_receive(uint32_t request_id, uint32_t offset, const Tuple *bytes);
bool voice_reply_stop(void);
#endif
