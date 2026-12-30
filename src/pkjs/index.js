var settings = require('./settings');
var watch = require('./watch');
var model = require('./model');
var audioInput = require('./audio_input');
var tools = require('./tools');

Pebble.addEventListener('configmessage', require('./config_bridge'));
Pebble.addEventListener('audiostreamstart', audioInput.start);
Pebble.addEventListener('audiostream', audioInput.data);
Pebble.addEventListener('audiostreamstop', audioInput.stop);

Pebble.addEventListener('ready', function() {
  var startupSettings = settings.loadSettings('startup');

  settings.logDebug('ready');
  model.resetChatHistory();
  watch.syncWatchSettings(startupSettings, true);
  tools.warmMcpTools(startupSettings);
});

Pebble.addEventListener('appmessage', function(e) {
  var dict = e.payload || {};
  var requestId = dict.RequestId || 0;

  if (dict.ApprovalDecision !== undefined && dict.ApprovalDecision !== null) {
    watch.handleActionApprovalResponse(dict);
    return;
  }

  if (dict.HealthSummaryRequest) {
    watch.handleHealthInfoResponse(dict);
    return;
  }

  if (dict.RequestCancel) {
    audioInput.cancel(requestId);
    settings.logDebug('appmessage request cancel id=' + requestId);
    model.cancelCompletion(requestId);
    return;
  }

  if (dict.RequestRetry !== undefined && dict.RequestRetry !== null) {
    settings.logDebug('appmessage request retry id=' + requestId + ' failed_id=' + dict.RequestRetry);
    model.retryCompletion(requestId, dict.RequestRetry);
    return;
  }

  if (dict.ChatReset) {
    audioInput.cancel();
    settings.logDebug('appmessage chat reset');
    model.resetChatHistory();
  }

  if (dict.AudioStart) { audioInput.begin(requestId); return; }
  if (dict.AudioSubmit) { audioInput.submit(requestId); return; }
  if (dict.AudioOffset !== undefined) { watch.sendAudioBlock(requestId, dict.AudioOffset); return; }

  if (dict.PastTransferCancel) {
    watch.cancelPastTransfer(dict.PastTransferCancel);
    return;
  }
  if (dict.PastTransferId && (dict.PastChatsRequest || dict.PastChatLoad || dict.PastChatDelete)) {
    watch.beginPastTransfer(dict.PastTransferId);
  }
  if (dict.PastChatsRequest) {
    var listSettings = settings.loadSettings();
    settings.logDebug('appmessage past chats request preserve=' + (listSettings.PreserveChats ? '1' : '0'));
    if (!listSettings.PreserveChats) {
      watch.sendPastChatsError('Enable Preserve Chats in settings.');
      return;
    }
    watch.sendPastChats(model.listSavedChats());
    return;
  }

  if (dict.PastChatLoad) {
    var loadSettings = settings.loadSettings();
    var chat = null;

    if (!loadSettings.PreserveChats) {
      watch.sendPastChatsError('Enable Preserve Chats in settings.');
      return;
    }

    chat = model.loadSavedChat(dict.PastChatLoad);
    if (!chat) {
      watch.sendPastChatsError('Saved chat not found.');
      return;
    }
    watch.sendPastChatTranscript(chat, loadSettings);
    return;
  }

  if (dict.PastChatDelete) {
    if (model.deleteSavedChat(dict.PastChatDelete) === false) {
      watch.sendPastChatsError('Could not delete saved chat.');
      return;
    }
    watch.sendPastChatDeleted(dict.PastChatDelete);
    watch.sendPastChats(model.listSavedChats());
    return;
  }

  if (dict.RequestText) {
    audioInput.cancel();
    settings.logDebug('appmessage request id=' + requestId + ' textChars=' + String(dict.RequestText || '').length);
    model.requestCompletion(requestId, dict.RequestText);
  }
});
