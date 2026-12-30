#include "voice_reply.h"

#if defined(PBL_SPEAKER)
#include "voice_decoder.h"

#define BLOCK 880
#define CAPACITY (BLOCK * 4)

static uint32_t prv_min(uint32_t a, uint32_t b) { return a < b ? a : b; }

static struct {
  uint32_t id, size, received, consumed;
  uint8_t ring[CAPACITY];
  int16_t pcm[256];
  uint32_t pcm_pos, pcm_size;
  VoiceDecoder decoder;
  AppTimer *timer;
  unsigned wait_ticks, ticks;
  uint8_t volume;
  bool open, draining;
} s;

bool voice_reply_stop(void) {
  if (!s.size) return false;
  if (s.timer) app_timer_cancel(s.timer);
  if (s.open) speaker_stream_close();
  if (s.open || s.draining) speaker_stop();
  memset(&s, 0, sizeof(s));
  return true;
}

// Only pull a block when there is room. Offset doubles as a retry token.
static void prv_fetch(void) {
  if (s.received >= s.size || s.received - s.consumed > CAPACITY - BLOCK || s.wait_ticks) return;
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) return;
  dict_write_uint32(iter, MESSAGE_KEY_RequestId, s.id);
  dict_write_uint32(iter, MESSAGE_KEY_AudioOffset, s.received);
  dict_write_end(iter);
  if (app_message_outbox_send() == APP_MSG_OK) s.wait_ticks = 80;
}

void voice_reply_receive(uint32_t id, uint32_t offset, const Tuple *bytes) {
  if (!s.size || s.id != id || offset != s.received || !bytes || bytes->type != TUPLE_BYTE_ARRAY ||
      bytes->length != prv_min(BLOCK, s.size - offset) || offset - s.consumed > CAPACITY - BLOCK) return;
  memcpy(s.ring + offset % CAPACITY, bytes->value->data, bytes->length);
  s.received += bytes->length;
  s.wait_ticks = 0;
  s.ticks = 0;
  prv_fetch();
}

static void prv_pump(void *context) {
  (void)context;
  s.timer = NULL;
  if (++s.ticks > 500 || quiet_time_is_active() || speaker_is_muted() ||
      (s.draining && speaker_get_status() == SpeakerStatusIdle)) {
    voice_reply_stop();
    return;
  }
  if (s.wait_ticks) s.wait_ticks--;
  prv_fetch();
  if (!s.open && !s.draining && s.received >= prv_min(s.size, BLOCK * 3)) {
    if (speaker_get_status() != SpeakerStatusIdle ||
        !speaker_stream_open(SpeakerPcmFormat_8kHz_16bit, s.volume)) {
      voice_reply_stop();
      return;
    }
    s.open = true;
  }
  for (int n = 0; s.open && n < 4; n++) {
    if (s.pcm_pos == s.pcm_size) {
      if (s.consumed == s.size) {
        speaker_stream_close();
        s.open = false;
        s.draining = true;
        break;
      }
      if (s.consumed == s.received) break;
      uint32_t count = prv_min(128, s.received - s.consumed);
      for (uint32_t i = 0; i < count; i++) {
        uint8_t code = s.ring[s.consumed++ % CAPACITY];
        s.pcm[2*i] = voice_decode(&s.decoder, code & 15);
        s.pcm[2*i+1] = voice_decode(&s.decoder, code >> 4);
      }
      s.pcm_pos = 0;
      s.pcm_size = count * 4;
    }
    s.pcm_pos += speaker_stream_write((uint8_t *)s.pcm + s.pcm_pos, s.pcm_size - s.pcm_pos);
    if (s.pcm_pos < s.pcm_size) break;
  }
  s.timer = app_timer_register(20, prv_pump, NULL);
  if (!s.timer) voice_reply_stop();
}

bool voice_reply_start(uint32_t id, uint32_t size, uint8_t volume) {
  voice_reply_stop();
  if (!size || size > 120000 || quiet_time_is_active() || speaker_is_muted()) return false;
  s.size = size;
  s.id = id;
  s.volume = volume;
  prv_pump(NULL);
  return s.size != 0;
}
#endif
