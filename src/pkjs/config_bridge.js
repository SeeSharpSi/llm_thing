var settings = require('./settings');
var providers = require('./providers');
var parseHeaders = require('./provider_headers');
var drafts = require('./config_drafts');
var checks = require('./config_checks');
var memory = require('./memory_store');
var model = require('./model');
var sources = require('./plugin_sources');
var actions = require('./plugin_actions');
var tools = require('./tools');
var watch = require('./watch');

var opened;
var initialNotes;
var previewSent = false;

function catalogue() {
  // A malformed third-party catalogue must not lock the user out of settings.
  var source;
  var action;
  try { source = sources.getCatalogue(); }
  catch (ignore) { source = { sources: [], status: 'Plugin sources unavailable.' }; }
  try { action = actions.getCatalogue(); }
  catch (ignore) { action = { actions: [], status: 'Plugin actions unavailable.' }; }
  return {
    ok: true, sources: source.sources, sourceStatus: source.status,
    actions: action.actions, actionStatus: action.status
  };
}

function openDraft() {
  // Keep generated IDs stable until the first save of a legacy installation.
  opened = providers.ensureProviders(settings.loadSettings('configuration'));
  opened = providers.applySelections(opened);
  initialNotes = JSON.stringify(memory.listMemories(memory.MAX_MEMORIES));
  var page = drafts.redact(opened);
  page.MemoriesJson = initialNotes;
  return page;
}

function save(page) {
  if (!page || typeof page.ProvidersJson !== 'string' || typeof page.Model !== 'string') {
    return { ok: false, error: 'Incomplete settings. Reopen the page and try again.' };
  }
  var merged = drafts.restore(page, opened);
  var previous = memory.listMemories(memory.MAX_MEMORIES);
  var replace = page.MemoriesJson !== undefined && page.MemoriesJson !== initialNotes;
  var notes;
  delete merged.MemoriesJson;
  delete merged.ConfigAction;
  var list = providers.parseList(merged.ProvidersJson);
  if (!list.length) {
    return { ok: false, error: 'Add a provider before saving.' };
  }
  var main = providers.findProvider(list, merged.MainProviderId);
  var selectedModel = settings.trim(merged.Model);
  if (!main || !providers.originOf(main.endpoint) || !selectedModel) {
    return { ok: false, error: 'Choose a model with a valid provider endpoint.' };
  }
  if (main.models.indexOf(selectedModel) === -1) {
    return { ok: false, error: 'Choose a model from the selected provider.' };
  }
  var previousMainId = opened && opened.MainProviderId ? String(opened.MainProviderId) : '';
  var previousOrigin = providers.originOf(opened && opened.Endpoint);
  var next = providers.applySelections(settings.extend(settings.DEFAULT_SETTINGS, merged));
  var providerChanged = previousMainId !== String(next.MainProviderId || '') ||
    previousOrigin !== providers.originOf(next.Endpoint);
  for (var i = 0; i < list.length; i += 1) {
    var headerError = parseHeaders(providers.headerRecord(list[i]), list[i].endpoint).error;
    if (headerError) { return { ok: false, error: 'Provider ' + (i + 1) + ': ' + headerError }; }
  }
  if (next.AudioMode && (!providers.originOf(next.AudioEndpoint) || !settings.trim(next.AudioModel))) {
    return { ok: false, error: 'Choose a direct audio model or turn off Direct Audio.' };
  }
  if (next.CustomTranscription && (!providers.originOf(next.TranscriptionEndpoint) || !settings.trim(next.TranscriptionModel))) {
    return { ok: false, error: 'Choose a transcription model or turn off Custom Transcription.' };
  }
  if (next.CustomTts && (!providers.originOf(next.TtsEndpoint) || !settings.trim(next.TtsModel))) {
    return { ok: false, error: 'Choose a speech model or turn off Custom Text-to-Speech.' };
  }
  var servers = JSON.parse(next.McpServersJson || '[]');
  for (var j = 0; j < servers.length; j += 1) {
    if (servers[j].enabled && !tools.isValidMcpUrl(servers[j].url)) {
      return { ok: false, error: 'MCP server ' + (j + 1) + ': use HTTPS or localhost.' };
    }
  }
  if (replace) {
    if (JSON.stringify(previous) !== initialNotes) {
      return { ok: false, error: 'Memories changed on the phone. Reopen settings before editing them.' };
    }
    notes = JSON.parse(page.MemoriesJson);
    if (!Array.isArray(notes) || notes.length > memory.MAX_MEMORIES || !memory.replaceMemories(notes)) {
      return { ok: false, error: 'Could not save memories. Check the notes and phone storage.' };
    }
  }
  if (!settings.saveSettings(next)) {
    if (replace) { memory.replaceMemories(previous); }
    watch.sendMessage({ SettingsError: 'Settings not saved. Check phone storage.' });
    return { ok: false, error: 'Settings not saved. Check phone storage.' };
  }
  // The old WebView kept a redundant copy of provider credentials.
  try { localStorage.removeItem('clay-settings'); } catch (ignore) {}
  if (providerChanged && model && typeof model.resetChatHistory === 'function') {
    model.resetChatHistory('provider-change');
  }
  watch.syncWatchSettings(next, previewSent);
  previewSent = false;
  tools.warmMcpTools(next);
  return { ok: true, settings: openDraft() };
}

function preview(message, reply) {
  var enabled = message.type === 'preview';
  var payload = { SettingsPreview: enabled ? 1 : 0 };
  if (enabled) {
    var snapshot = watch.buildWatchSettings(settings.extend(opened, message.settings));
    ['FontSize', 'BuzzStrength', 'TextColor', 'BackgroundColor', 'PromptBackgroundColor', 'BoldTextColor']
      .forEach(function(key) { payload[key] = snapshot[key]; });
    previewSent = true;
  }
  watch.sendMessage(payload, function() {
    reply({ ok: true, message: enabled ? 'Preview on watch for 15 seconds.' : 'Preview ended.' });
  }, function() {
    reply({ ok: false, error: 'Open LLM Thing on the watch and try again.' });
  });
}

function dispatch(message, reply) {
  if (message.type === 'load') {
    var result = catalogue();
    result.settings = openDraft();
    return reply(result);
  }
  if (!opened) { return reply({ ok: false, error: 'Reopen settings to reconnect to the phone.' }); }
  switch (message.type) {
    case 'catalogue': return reply(catalogue());
    case 'models':
    case 'voices':
    case 'testProvider':
      return checks.run({ type: message.type, model: message.model,
        provider: drafts.restoreProvider(message.provider, opened) }, reply);
    case 'testMcp':
      return checks.run({ type: message.type, server: drafts.restoreServer(message.server, opened) }, reply);
    case 'deleteChats':
      return reply(model.deleteAllSavedChats() === false ?
        { ok: false, error: 'Could not delete saved chats.' } : { ok: true });
    case 'preview':
    case 'restorePreview': return preview(message, reply);
    case 'export': return reply({ ok: true, backup: drafts.exportBackup(message.settings) });
    case 'import': return reply({ ok: true, settings: drafts.importBackup(message.backup, message.settings) });
    case 'save': return reply(save(message.settings));
    default: return reply({ ok: false, error: 'Unknown settings request.' });
  }
}

module.exports = function(event) {
  var done = false;
  function reply(value) {
    if (done) { return; }
    done = true;
    event.respond(value);
  }
  try {
    dispatch(event.data || {}, reply);
  } catch (error) {
    // Never echo parser exceptions containing a fragment of the draft.
    reply({ ok: false, error: error.publicMessage || 'Invalid settings. Check the entries and try again.' });
  }
};
