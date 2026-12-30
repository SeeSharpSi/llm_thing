module.exports = [
  {
    "type": "settings_header"
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Providers"
      },
      {
        "type": "providers_manager",
        "messageKey": "ProvidersJson",
        "defaultValue": "[]"
      },
      {
        "type": "heading",
        "defaultValue": "Model"
      },
      {
        "type": "input",
        "messageKey": "Model",
        "defaultValue": "gpt-4.1-mini",
        "attributes": { "type": "hidden" }
      },
      {
        "type": "model_choice",
        "messageKey": "MainProviderId",
        "providersKey": "ProvidersJson",
        "modelKey": "Model",
        "label": "Model",
        "description": "",
        "defaultValue": ""
      },
      {
        "type": "select",
        "messageKey": "ApiMode",
        "label": "API Mode",
        "description": "Auto uses Chat Completions for /v1 base URLs or follows the full endpoint suffix. It tries other protocols on HTTP 500. Choose a mode to pin the protocol.",
        "defaultValue": "auto",
        "options": [
          {
            "label": "Auto (detect from endpoint)",
            "value": "auto"
          },
          {
            "label": "Responses",
            "value": "responses"
          },
          {
            "label": "Chat Completions",
            "value": "chat-completions"
          },
          {
            "label": "Messages",
            "value": "messages"
          }
        ]
      },
      {
        "type": "input",
        "messageKey": "MaxOutputTokens",
        "label": "Max Output Tokens",
        "description": "Leave at 0 for the model default. A low limit can cut answers short.",
        "defaultValue": 0,
        "attributes": {
          "type": "number",
          "min": 0,
          "max": 100000,
          "step": 128
        }
      },
      {
        "type": "select",
        "messageKey": "ReasoningEffort",
        "label": "Reasoning Effort",
        "defaultValue": "",
        "options": [
          {
            "label": "Off (provider default)",
            "value": ""
          },
          {
            "label": "None",
            "value": "none"
          },
          {
            "label": "Minimal",
            "value": "minimal"
          },
          {
            "label": "Low",
            "value": "low"
          },
          {
            "label": "Medium",
            "value": "medium"
          },
          {
            "label": "High",
            "value": "high"
          }
        ]
      },
      {
        "type": "input",
        "messageKey": "RequestTimeoutMs",
        "label": "Request Timeout (ms)",
        "description": "Maximum wait for each model API request. Tool requests use their own timeouts.",
        "defaultValue": 60000,
        "attributes": {
          "type": "number",
          "min": 1000,
          "step": 1000
        }
      }
    ]
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Prompt"
      },
      {
        "type": "prompt_editor",
        "messageKey": "SystemPrompt",
        "label": "System prompt",
        "defaultValue": "You are a helpful assistant. Keep answers concise for a watch screen. The current date-time is $DATETIME.",
        "description": "Use $DATETIME for your phone’s date and time. The watch supports bold text.",
        "attributes": {
          "placeholder": "System prompt, e.g. Today is $DATETIME."
        }
      },
      {
        "type": "toggle",
        "messageKey": "StreamResponses",
        "label": "Stream Responses (experimental)",
        "description": "Show plain text early for tool-free Responses requests with Show Thinking off. Requires incremental phone networking. An incomplete stream may require another model request.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "PerformanceDiagnostics",
        "label": "Performance Diagnostics",
        "description": "Log timing, cache use and message counts without prompt or response text.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "ShowThinking",
        "label": "Show Thinking",
        "description": "Show reasoning summaries when the provider supplies them.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "ShowInputContextSize",
        "label": "Show Input Context Size",
        "description": "Show returned input token count in the thinking screen top-left corner.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "ShowOutputContextSize",
        "label": "Show Output Context Size",
        "description": "Show returned output token count in the thinking screen top-right corner.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "PreserveChats",
        "label": "Preserve Chats",
        "description": "Save chats on the phone. When enabled, press DOWN on the app home screen to resume or delete saved chats.",
        "defaultValue": false
      },
      {
        "type": "button",
        "id": "DeleteAllPastChats",
        "defaultValue": "Delete All Past Chats",
        "description": "Deletes saved chats from the phone. Turning Preserve Chats off does not delete saved chats."
      },
      {
        "type": "input",
        "id": "ConfigActionInput",
        "messageKey": "ConfigAction",
        "defaultValue": "",
        "attributes": {
          "type": "hidden"
        }
      },
      {
        "type": "builtin_tools",
        "id": "BuiltinTools",
        "defaultValue": ""
      },
      {
        "type": "toggle",
        "messageKey": "WebSearchEnabled",
        "label": "Web Fetch",
        "description": "Allow the model to fetch HTTP(S) pages and read them in bounded Markdown chunks.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "GeolocationToolEnabled",
        "label": "Geolocation Tool",
        "description": "Allow the model to request the phone's current location.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "TimelineToolEnabled",
        "label": "Timeline Pins Tool",
        "description": "Allow the model to create, update, and delete this app's Pebble timeline pins.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "HealthToolEnabled",
        "label": "Health Info",
        "description": "Allow the model to query relevant Pebble Health statistics and activity sessions from the watch.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "SleepToolEnabled",
        "label": "Sleep Tool",
        "description": "Allow the model to wait a requested number of milliseconds, up to 60 seconds per call, before continuing.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "PebbleMemoryToolEnabled",
        "label": "Pebble Memory",
        "description": "Allow the model to save, search, and delete short intentional notes stored on this phone.",
        "defaultValue": false
      },
      {
        "type": "toggle",
        "messageKey": "CodeMode",
        "label": "Code Mode (experimental)",
        "description": "Let the model run scripts on this phone using enabled tools. Requires a supported worker runtime. Falls back to ordinary tools if unavailable.",
        "defaultValue": false
      },
      {
        "type": "input",
        "messageKey": "MaxToolCalls",
        "label": "Max Tool Calls",
        "description": "Maximum phone-side tool calls per request, up to 16. Use 0 to disable all tools.",
        "defaultValue": 4,
        "attributes": {
          "type": "number",
          "min": 0,
          "max": 16,
          "step": 1
        }
      }
    ]
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Watch Display"
      },
      {
        "type": "select",
        "messageKey": "FontSize",
        "label": "Font Size",
        "defaultValue": "18",
        "options": [
          {
            "label": "Small",
            "value": "14"
          },
          {
            "label": "Normal",
            "value": "18"
          },
          {
            "label": "Large",
            "value": "24"
          },
          {
            "label": "Huge",
            "value": "28"
          }
        ]
      },
      {
        "type": "select",
        "messageKey": "BuzzStrength",
        "label": "Response Buzz",
        "defaultValue": "1",
        "options": [
          {
            "label": "Off",
            "value": "0"
          },
          {
            "label": "Light",
            "value": "1"
          },
          {
            "label": "Medium",
            "value": "2"
          },
          {
            "label": "Strong",
            "value": "3"
          }
        ]
      },
      {
        "type": "toggle",
        "messageKey": "SpeakerFeedbackEnabled",
        "label": "Response Sound",
        "description": "Play Herdr's completion sound on speaker-equipped watches. Quiet Time and system mute suppress playback.",
        "defaultValue": false
      },
      {
        "type": "input",
        "messageKey": "ScrollLines",
        "label": "Scroll Lines",
        "description": "Lines moved per UP/DOWN click.",
        "defaultValue": 3,
        "attributes": {
          "type": "number",
          "min": 1,
          "max": 10,
          "step": 1
        }
      },
      {
        "type": "toggle",
        "messageKey": "TouchScrollEnabled",
        "label": "Touch Scroll",
        "description": "Enable drag and momentum scrolling on touchscreen watches.",
        "defaultValue": true
      },
      {
        "type": "color",
        "messageKey": "TextColor",
        "label": "Text Color",
        "defaultValue": 0
      },
      {
        "type": "color",
        "messageKey": "BackgroundColor",
        "label": "Background Color",
        "defaultValue": 16777215
      },
      {
        "type": "color",
        "messageKey": "PromptBackgroundColor",
        "label": "Prompt Background Color",
        "defaultValue": 11184810
      },
      {
        "type": "color",
        "messageKey": "BoldTextColor",
        "label": "Bold Text Color",
        "defaultValue": 0
      },
      {
        "type": "toggle",
        "messageKey": "StartDictationQuickLaunch",
        "label": "Start in Dictation when Quick Launched",
        "description": "Open dictation automatically when the app is launched from Quick Launch.",
        "defaultValue": false
      },
      {
        "type": "button",
        "id": "ResetWatchDisplay",
        "defaultValue": "Reset Watch Display Defaults",
        "description": "Restore all Watch Display options to their defaults."
      }
    ]
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Settings Backup"
      },
      {
        "type": "settings_io",
        "id": "SettingsIo",
        "defaultValue": ""
      }
    ]
  },
  {
    "type": "section",
    "items": [
      {
        "type": "mcp_servers",
        "messageKey": "McpServersJson",
        "defaultValue": "[]"
      },
      {
        "type": "input",
        "messageKey": "McpDiscoveryTimeoutMs",
        "label": "MCP Discovery Timeout (ms)",
        "description": "Chat starts with tools discovered within this foreground wait. Does not change MCP warmup or MCP tool-call timeouts.",
        "defaultValue": 3000,
        "attributes": {
          "type": "number",
          "min": 1000,
          "max": 30000,
          "step": 1
        }
      },
      {
        "type": "plugin_sources",
        "messageKey": "PluginSourcesJson",
        "defaultValue": "[]"
      },
      {
        "type": "plugin_actions",
        "messageKey": "PluginActionsJson",
        "defaultValue": "[]"
      },
      {
        "type": "memory_manager",
        "messageKey": "MemoriesJson",
        "defaultValue": "[]"
      }
    ]
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Experimental"
      },
      {
        "type": "heading",
        "defaultValue": "Audio"
      },
      {
        "type": "toggle",
        "messageKey": "AudioMode",
        "label": "Direct Audio",
        "description": "Send up to 30 seconds of watch audio directly to a model. This turns off custom transcription and text-to-speech. Allow microphone access in Pebble.",
        "defaultValue": false
      },
      {
        "type": "input",
        "messageKey": "AudioModel",
        "defaultValue": "",
        "attributes": { "type": "hidden" }
      },
      {
        "type": "provider_choice",
        "messageKey": "AudioProviderId",
        "providersKey": "ProvidersJson",
        "modelKey": "AudioModel",
        "label": "Audio model",
        "description": "SELECT starts recording. Press again to send or BACK to discard. None keeps Pebble dictation.",
        "allowNone": true,
        "defaultValue": ""
      },
      {
        "type": "toggle",
        "messageKey": "SpokenReplies",
        "label": "Spoken Replies",
        "description": "Play replies from the direct audio model on the watch speaker.",
        "defaultValue": false
      },
      {
        "type": "input",
        "messageKey": "AudioVoice",
        "label": "Reply voice",
        "description": "Leave blank for the default voice. Voice IDs vary by model. Clear this field when switching models.",
        "defaultValue": ""
      },
      {
        "type": "toggle",
        "messageKey": "ConfirmPlayback",
        "label": "Confirm Before Playing",
        "description": "For all spoken replies, require SELECT to play. BACK skips. When off, spoken replies play automatically.",
        "defaultValue": false
      },
      {
        "type": "select",
        "messageKey": "PlaybackVolume",
        "label": "Speaker Volume",
        "description": "Applies to speech only. Response Sound has a separate volume.",
        "defaultValue": "45",
        "options": [
          {
            "label": "15% (Very low)",
            "value": "15"
          },
          {
            "label": "30% (Low)",
            "value": "30"
          },
          {
            "label": "45% (default)",
            "value": "45"
          },
          {
            "label": "60% (High)",
            "value": "60"
          },
          {
            "label": "75% (Very high)",
            "value": "75"
          },
          {
            "label": "90% (Loud)",
            "value": "90"
          },
          {
            "label": "100% (Maximum)",
            "value": "100"
          }
        ]
      },
      {
        "type": "heading",
        "defaultValue": "Transcription"
      },
      {
        "type": "toggle",
        "messageKey": "CustomTranscription",
        "label": "Custom Transcription",
        "description": "Transcribe watch recordings before sending the text to your chat model. This turns off Direct Audio.",
        "defaultValue": false
      },
      {
        "type": "input",
        "messageKey": "TranscriptionModel",
        "defaultValue": "",
        "attributes": { "type": "hidden" }
      },
      {
        "type": "provider_choice",
        "messageKey": "TranscriptionProviderId",
        "providersKey": "ProvidersJson",
        "modelKey": "TranscriptionModel",
        "label": "Transcription model",
        "description": "Choose a model that supports /audio/transcriptions.",
        "allowNone": true,
        "defaultValue": ""
      },
      {
        "type": "heading",
        "defaultValue": "Text to Speech"
      },
      {
        "type": "toggle",
        "messageKey": "CustomTts",
        "label": "Custom Text-to-Speech",
        "description": "Read chat replies aloud on the watch. Works with custom transcription and turns off Direct Audio.",
        "defaultValue": false
      },
      {
        "type": "input",
        "messageKey": "TtsModel",
        "defaultValue": "",
        "attributes": { "type": "hidden" }
      },
      {
        "type": "provider_choice",
        "messageKey": "TtsProviderId",
        "providersKey": "ProvidersJson",
        "modelKey": "TtsModel",
        "label": "Speech model",
        "description": "Choose a model that supports /audio/speech.",
        "allowNone": true,
        "defaultValue": ""
      },
      {
        "type": "input",
        "messageKey": "TtsPrompt",
        "label": "Custom speech prompt",
        "description": "Appended to the system prompt while Custom Text-to-Speech is on. For example: Keep replies short and easy to speak aloud.",
        "defaultValue": "",
        "attributes": {
          "type": "text",
          "placeholder": "Optional extra system prompt for spoken replies."
        }
      }
    ]
  },
  {
    "type": "submit",
    "defaultValue": "Save Settings"
  }
];
