module.exports = [
  {
    "type": "heading",
    "defaultValue": "LLM Thing"
  },
  {
    "type": "text",
    "defaultValue": "Configure the OpenAI-compatible endpoint used by the phone. Built-in and MCP tools are called by the phone, so endpoints do not need native tool support."
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Endpoint"
      },
      {
        "type": "input",
        "messageKey": "Endpoint",
        "label": "Endpoint URL",
        "description": "Use a base URL ending in /v1 or a full API endpoint.",
        "defaultValue": "https://api.openai.com/v1/responses",
        "attributes": {
          "type": "url",
          "placeholder": "https://api.openai.com/v1/responses"
        }
      },
      {
        "type": "input",
        "messageKey": "ApiKey",
        "label": "API Key",
        "defaultValue": "",
        "attributes": {
          "type": "password",
          "placeholder": "sk-..."
        }
      },
      {
        "type": "model_selector",
        "messageKey": "Model",
        "label": "Model",
        "defaultValue": "gpt-4.1-mini",
        "placeholder": "gpt-4.1-mini",
        "description": "Refresh models here, choose a model, then tap Save Settings."
      },
      {
        "type": "input",
        "messageKey": "ModelListJson",
        "defaultValue": "",
        "attributes": { "type": "hidden" }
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
        "description": "0 lets the model choose. >0 caps output length; may affect reasoning depth, keep 0 when reasoning matter.",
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
        "type": "input",
        "messageKey": "SystemPrompt",
        "label": "System Prompt <button type=\"button\" aria-label=\"System prompt help\" title=\"System prompt help\" onclick=\"event.preventDefault(); event.stopPropagation(); alert('Use $DATETIME to insert the phone current date and time. Watch display currently supports bold Markdown only; italics and strikethrough are not rendered.'); return false;\" style=\"appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;vertical-align:middle;width:20px;min-width:20px;max-width:20px;height:20px;min-height:20px;max-height:20px;margin:0 0 2px 6px;border:1px solid #6b7788;border-radius:999px;background:linear-gradient(#ffffff,#e8edf4);color:#263241;font-size:12px;font-weight:700;line-height:20px;text-align:center;padding:0;box-shadow:0 1px 2px rgba(15,23,42,.18);\">?</button>",
        "defaultValue": "You are a helpful assistant. Keep answers concise for a watch screen. Format your responses in markdown, but only use bold text and lists. The current date-time is $DATETIME.",
        "description": "Use $DATETIME to insert the phone current date and time. Watch display supports bold Markdown only.",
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
        "description": "Responses API requests reasoning summaries. Chat completions show provider-visible reasoning fields or <think> blocks only.",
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
    "type": "submit",
    "defaultValue": "Save Settings"
  }
];
