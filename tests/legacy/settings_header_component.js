// Clay serializes initialize into the settings WebView. Move the existing
// controls so collapsed panels keep their values, handlers and backup support.
module.exports = {
  name: 'settings_header',
  manipulator: 'html',
  template: '<header class="masthead"><h1>LLM <span>Thing</span></h1><input type="hidden" data-manipulator-target></header>',
  initialize: function(utils, clay) {
    var header = this.$element[0];

    clay.on(clay.EVENTS.AFTER_BUILD, function() {
      var form = header.parentNode;
      var submit = form.querySelector('.component-submit');

      function field(key) {
        return clay.getItemByMessageKey(key).$element[0];
      }

      function panel(title, hint, section) {
        var wrap = document.createElement('details');
        var summary = document.createElement('summary');
        var body = section || document.createElement('div');
        body.classList.add('section');
        wrap.className = 'panel';
        summary.innerHTML = '<div>' + title + '<span>' + hint + '</span></div>';
        wrap.appendChild(summary);
        wrap.appendChild(body);
        form.insertBefore(wrap, submit);
        return body;
      }

      function move(body, keys) {
        keys.forEach(function(key) { body.appendChild(field(key)); });
      }

      var connection = field('ProvidersJson').parentNode;
      connection.classList.add('connection');
      var providers = connection.querySelector('summary');
      var selected = document.createElement('span');
      providers.appendChild(selected);
      function showProvider() {
        var list = connection.querySelector('[data-model-choice]');
        var option = list.options[list.selectedIndex];
        selected.textContent = (option && option.parentNode.label) || 'Set up';
      }
      new MutationObserver(showProvider).observe(connection.querySelector('[data-model-choice]'), { childList: true });
      connection.addEventListener('change', showProvider);
      showProvider();

      panel('Conversation', 'System prompt, thinking and chat history', field('SystemPrompt').parentNode);
      panel('Watch', 'Text, colors, scrolling and alerts', field('FontSize').parentNode);
      var tools = panel('Tools & memory', 'Permissions, plugins and MCP servers');
      tools.appendChild(clay.getItemById('BuiltinTools').$element[0]);
      move(tools, ['MemoriesJson', 'PluginSourcesJson', 'McpServersJson']);
      var advanced = panel('Advanced', 'API mode, limits, streaming and diagnostics');
      move(advanced, ['ApiMode', 'MaxOutputTokens', 'ReasoningEffort', 'RequestTimeoutMs',
        'McpDiscoveryTimeoutMs', 'StreamResponses', 'PerformanceDiagnostics']);
      panel('Backup', 'Export or restore settings', clay.getItemById('SettingsIo').$element[0].parentNode);
      var audio = panel('Experimental', 'Direct audio, transcription and speech', field('AudioMode').parentNode);
      move(audio, ['AudioVoice', 'ConfirmPlayback', 'PlaybackVolume']);

      function visible(keys, enabled) {
        keys.forEach(function(key) { field(key).hidden = !enabled; });
      }

      visible(['Model', 'AudioModel', 'TranscriptionModel', 'TtsModel'], false);
      function checked(key) { return field(key).querySelector('input').checked; }
      function update() {
        var direct = checked('AudioMode');
        var speech = checked('CustomTts');
        visible(['AudioProviderId', 'SpokenReplies'], direct);
        visible(['TranscriptionProviderId'], checked('CustomTranscription'));
        visible(['TtsProviderId', 'TtsPrompt'], speech);
        visible(['AudioVoice', 'ConfirmPlayback', 'PlaybackVolume'], speech || (direct && checked('SpokenReplies')));
      }
      ['AudioMode', 'SpokenReplies', 'CustomTranscription', 'CustomTts'].forEach(function(key) {
        clay.getItemByMessageKey(key).on('change', update);
      });
      update();
    });
  }
};
