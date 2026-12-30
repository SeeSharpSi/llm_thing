var TOOL_VALIDATION_MAX_DEPTH = 64;
var TOOL_VALIDATION_MAX_OBJECT_PROPERTIES = 256;
var TOOL_VALIDATION_MAX_WORK = 2048;
var TOOL_VALIDATION_MAX_SIGNATURE_CHARS = 65536;
var TOOL_VALIDATION_MAX_SAFE_INTEGER = 9007199254740991;
var KNOWN_READ_ONLY_BUILTINS = {
  pebble_memory_search: true,
  web_fetch: true,
  pebble_get_location: true,
  pebble_timeline_list_pins: true,
  pebble_health_info: true
};

function hasOwn(object, key) {
  return object !== null && object !== undefined && Object.prototype.hasOwnProperty.call(object, key);
}

function isArrayValue(value) {
  return Object.prototype.toString.call(value) === '[object Array]';
}

function requiredSchemaAllowsEmptyString(schema) {
  if (!isObjectValue(schema)) {
    return false;
  }
  if (schema.type === 'string') {
    return true;
  }
  return isArrayValue(schema.type) && schema.type.indexOf('string') !== -1;
}

function isMissingRequiredValue(value, key, properties) {
  var child;
  var childSchema;

  if (!hasOwn(value, key)) {
    return true;
  }
  child = value[key];
  if (child === undefined || child === null) {
    return true;
  }
  if (child === '') {
    childSchema = hasOwn(properties, key) ? properties[key] : null;
    return !requiredSchemaAllowsEmptyString(childSchema);
  }
  return false;
}

function isObjectValue(value) {
  return value && typeof value === 'object' && !isArrayValue(value);
}

function trimString(value) {
  return String(value).replace(/^\s+|\s+$/g, '');
}

function setOwnProperty(target, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value: value,
      writable: true,
      enumerable: true,
      configurable: true
    });
    return;
  }
  target[key] = value;
}

function valueMatchesType(value, type) {
  if (type === 'string') {
    return typeof value === 'string';
  }
  if (type === 'integer') {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
  }
  if (type === 'number') {
    return typeof value === 'number' && isFinite(value);
  }
  if (type === 'boolean') {
    return typeof value === 'boolean';
  }
  if (type === 'object') {
    return isObjectValue(value);
  }
  if (type === 'array') {
    return isArrayValue(value);
  }
  if (type === 'null') {
    return value === null;
  }
  return true;
}

function argValuesEqual(a, b) {
  if (typeof a !== typeof b) {
    return false;
  }
  if (a === null || b === null || typeof a === 'object') {
    return a === b;
  }
  return a === b;
}

function articleFor(type) {
  if (type === 'integer' || type === 'object' || type === 'array') {
    return 'an';
  }
  return 'a';
}

function joinToolArgPath(parent, child) {
  return parent ? parent + '.' + child : child;
}

function consumeToolValidationWork(state, amount, key) {
  state.work += amount;
  if (state.work > TOOL_VALIDATION_MAX_WORK) {
    return (key || 'Tool arguments') + ' exceeds validation work limit ' + TOOL_VALIDATION_MAX_WORK;
  }
  return '';
}

function consumeToolSignatureChars(state, amount, key) {
  state.signatureChars += amount;
  if (state.signatureChars > TOOL_VALIDATION_MAX_SIGNATURE_CHARS) {
    return (key || 'Tool arguments') + ' exceeds validation signature limit ' + TOOL_VALIDATION_MAX_SIGNATURE_CHARS;
  }
  return '';
}

function toolArgValueSignature(value, state, key, depth) {
  var type = typeof value;
  var token;
  var parts;
  var keys;
  var childKey;
  var childPath;
  var child;
  var item;
  var count = 0;
  var sortWork;
  var i;
  var error;

  if (depth > TOOL_VALIDATION_MAX_DEPTH) {
    return { error: (key || 'Tool arguments') + ' exceeds maximum validation depth ' + TOOL_VALIDATION_MAX_DEPTH };
  }
  error = consumeToolValidationWork(state, 1, key);
  if (error) {
    return { error: error };
  }

  if (value === null) {
    token = 'null';
    error = consumeToolSignatureChars(state, token.length, key);
    return error ? { error: error } : { value: token };
  }
  if (type === 'string' || type === 'number' || type === 'boolean') {
    if (type === 'string' && value.length > TOOL_VALIDATION_MAX_SIGNATURE_CHARS - state.signatureChars) {
      return { error: (key || 'Tool arguments') + ' exceeds validation signature limit ' + TOOL_VALIDATION_MAX_SIGNATURE_CHARS };
    }
    try {
      token = JSON.stringify(value);
    } catch (e) {
      token = undefined;
    }
    if (token === undefined) {
      token = type + ':' + String(value);
    }
    error = consumeToolSignatureChars(state, token.length, key);
    return error ? { error: error } : { value: token };
  }
  if (isArrayValue(value)) {
    parts = [];
    for (i = 0; i < value.length; i += 1) {
      item = toolArgValueSignature(value[i], state, key + '[' + i + ']', depth + 1);
      if (item.error) {
        return item;
      }
      parts.push(item.value);
    }
    error = consumeToolSignatureChars(state, parts.length + 1, key);
    return error ? { error: error } : { value: '[' + parts.join(',') + ']' };
  }
  if (isObjectValue(value)) {
    parts = [];
    keys = [];
    for (childKey in value) {
      if (!hasOwn(value, childKey)) {
        continue;
      }
      count += 1;
      if (count > TOOL_VALIDATION_MAX_OBJECT_PROPERTIES) {
        return { error: (key || 'Tool arguments') + ' exceeds validation property limit ' + TOOL_VALIDATION_MAX_OBJECT_PROPERTIES };
      }
      keys.push(childKey);
    }
    sortWork = count > 1 ? count * Math.ceil(Math.log(count) / Math.LN2) : count;
    error = consumeToolValidationWork(state, sortWork, key);
    if (error) {
      return { error: error };
    }
    keys.sort();
    for (i = 0; i < keys.length; i += 1) {
      childKey = keys[i];
      childPath = joinToolArgPath(key, childKey);
      if (childKey.length > TOOL_VALIDATION_MAX_SIGNATURE_CHARS - state.signatureChars) {
        return { error: childPath + ' exceeds validation signature limit ' + TOOL_VALIDATION_MAX_SIGNATURE_CHARS };
      }
      try {
        token = JSON.stringify(childKey);
      } catch (e2) {
        token = undefined;
      }
      if (token === undefined) {
        token = String(childKey);
      }
      error = consumeToolSignatureChars(state, token.length + 1, childPath);
      if (error) {
        return { error: error };
      }
      child = toolArgValueSignature(value[childKey], state, childPath, depth + 1);
      if (child.error) {
        return child;
      }
      parts.push(token + ':' + child.value);
    }
    error = consumeToolSignatureChars(state, parts.length + 1, key);
    return error ? { error: error } : { value: '{' + parts.join(',') + '}' };
  }

  token = type + ':' + String(value);
  error = consumeToolSignatureChars(state, token.length, key);
  return error ? { error: error } : { value: token };
}

function validateToolArgValue(value, schema, key, state, depth, root) {
  var type;
  var required;
  var properties;
  var itemSchema;
  var i;
  var matched;
  var childKey;
  var childPath;
  var collectionCount;
  var argError;
  var hasObjectShape;
  var seenUniqueItems;
  var signature;
  var enumCandidate;
  var enumValueSignature;
  var enumCandidateSignature;

  if (!isObjectValue(schema)) {
    return '';
  }
  if (depth > TOOL_VALIDATION_MAX_DEPTH) {
    return (key || 'Tool arguments') + ' exceeds maximum validation depth ' + TOOL_VALIDATION_MAX_DEPTH;
  }
  argError = consumeToolValidationWork(state, 1, key);
  if (argError) {
    return argError;
  }

  type = schema.type;
  if (type) {
    if (isArrayValue(type)) {
      matched = false;
      for (i = 0; i < type.length; i += 1) {
        if (valueMatchesType(value, type[i])) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        if (root) {
          return 'Tool arguments must be a JSON object';
        }
        return key + ' must be ' + type.join(' or ');
      }
    } else if (!valueMatchesType(value, type)) {
      if (root && type === 'object') {
        return 'Tool arguments must be a JSON object';
      }
      return key + ' must be ' + articleFor(type) + ' ' + type;
    }
  }

  if (isArrayValue(schema.enum) && schema.enum.length) {
    matched = false;
    enumValueSignature = null;
    for (i = 0; i < schema.enum.length; i += 1) {
      enumCandidate = schema.enum[i];
      if (value !== null && enumCandidate !== null && typeof value === 'object' && typeof enumCandidate === 'object') {
        if (isArrayValue(value) !== isArrayValue(enumCandidate)) {
          continue;
        }
        if (!enumValueSignature) {
          enumValueSignature = toolArgValueSignature(value, state, key, depth + 1);
          if (enumValueSignature.error) {
            return enumValueSignature.error;
          }
        }
        enumCandidateSignature = toolArgValueSignature(enumCandidate, state, key, depth + 1);
        if (enumCandidateSignature.error) {
          return enumCandidateSignature.error;
        }
        matched = enumValueSignature.value === enumCandidateSignature.value;
      } else {
        matched = argValuesEqual(value, enumCandidate);
      }
      if (matched) {
        break;
      }
    }
    if (!matched) {
      return key + ' must be one of ' + schema.enum.map(function(v) { return String(v); }).join(', ');
    }
  }

  if (schema.minimum !== undefined && typeof value === 'number' && value < schema.minimum) {
    return key + ' must be ' + schema.minimum + ' or greater';
  }
  if (schema.maximum !== undefined && typeof value === 'number' && value > schema.maximum) {
    return key + ' must be ' + schema.maximum + ' or less';
  }
  if (schema.minLength !== undefined && typeof value === 'string' && value.length < schema.minLength) {
    return key + ' must have length ' + schema.minLength + ' or greater';
  }
  if (schema.maxLength !== undefined && typeof value === 'string' && value.length > schema.maxLength) {
    return key + ' exceeds max length ' + schema.maxLength;
  }

  if (isArrayValue(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      if (schema.minItems === 1 && value.length === 0) {
        return key + ' must be nonempty';
      }
      return key + ' must contain at least ' + schema.minItems + ' item(s)';
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return key + ' must contain no more than ' + schema.maxItems + ' item(s)';
    }
    itemSchema = schema.items;
    if (isObjectValue(itemSchema)) {
      for (i = 0; i < value.length; i += 1) {
        argError = validateToolArgValue(value[i], itemSchema, key + '[' + i + ']', state, depth + 1, false);
        if (argError) {
          return argError;
        }
      }
    } else if (schema.uniqueItems !== true) {
      argError = consumeToolValidationWork(state, value.length, key);
      if (argError) {
        return argError;
      }
    }
    if (schema.uniqueItems === true) {
      seenUniqueItems = Object.create(null);
      for (i = 0; i < value.length; i += 1) {
        signature = toolArgValueSignature(value[i], state, key + '[' + i + ']', depth + 1);
        if (signature.error) {
          return signature.error;
        }
        if (hasOwn(seenUniqueItems, signature.value)) {
          return key + ' must contain unique items';
        }
        seenUniqueItems[signature.value] = true;
      }
    }
  }

  required = isArrayValue(schema.required) ? schema.required : [];
  properties = isObjectValue(schema.properties) ? schema.properties : {};
  hasObjectShape = schema.type === 'object' || schema.properties !== undefined || required.length > 0;
  if (hasObjectShape && !isObjectValue(value)) {
    if (type && isArrayValue(type) && value === null && valueMatchesType(value, type[0])) {
      return '';
    }
    if (!type) {
      return root ? 'Tool arguments must be a JSON object' : key + ' must be an object';
    }
  }

  if (isObjectValue(value)) {
    if (required.length > TOOL_VALIDATION_MAX_OBJECT_PROPERTIES) {
      return (key || 'Tool arguments') + ' schema exceeds validation property limit ' + TOOL_VALIDATION_MAX_OBJECT_PROPERTIES;
    }
    for (i = 0; i < required.length; i += 1) {
      childPath = joinToolArgPath(key, required[i]);
      if (isMissingRequiredValue(value, required[i], properties)) {
        return 'Missing required tool argument: ' + childPath;
      }
    }

    if (schema.additionalProperties === false) {
      collectionCount = 0;
      for (childKey in value) {
        if (!hasOwn(value, childKey)) {
          continue;
        }
        collectionCount += 1;
        if (collectionCount > TOOL_VALIDATION_MAX_OBJECT_PROPERTIES) {
          return (key || 'Tool arguments') + ' exceeds validation property limit ' + TOOL_VALIDATION_MAX_OBJECT_PROPERTIES;
        }
        childPath = joinToolArgPath(key, childKey);
        if (!hasOwn(properties, childKey)) {
          return 'Unsupported tool argument: ' + childPath;
        }
        argError = validateToolArgValue(value[childKey], properties[childKey], childPath, state, depth + 1, false);
        if (argError) {
          return argError;
        }
      }
    } else {
      collectionCount = 0;
      for (childKey in properties) {
        if (!hasOwn(properties, childKey) || !hasOwn(value, childKey)) {
          continue;
        }
        collectionCount += 1;
        if (collectionCount > TOOL_VALIDATION_MAX_OBJECT_PROPERTIES) {
          return (key || 'Tool arguments') + ' schema exceeds validation property limit ' + TOOL_VALIDATION_MAX_OBJECT_PROPERTIES;
        }
        childPath = joinToolArgPath(key, childKey);
        argError = validateToolArgValue(value[childKey], properties[childKey], childPath, state, depth + 1, false);
        if (argError) {
          return argError;
        }
      }
    }
  }

  return '';
}

function validateToolArgs(args, schema) {
  return validateToolArgValue(args, schema || {}, '', { work: 0, signatureChars: 0 }, 0, true);
}

function allowsArgumentCoercion(toolInfo) {
  var names;

  if (!toolInfo || typeof toolInfo !== 'object' || typeof toolInfo.validate === 'function') {
    return false;
  }
  if (toolInfo.kind === 'mcp') {
    names = toolInfo.server && toolInfo.server.readOnlyTools;
    return isArrayValue(names) && names.indexOf(toolInfo.toolName) !== -1;
  }
  if (toolInfo.kind !== 'builtin' || typeof toolInfo.builtinName !== 'string') {
    return false;
  }
  if (hasOwn(KNOWN_READ_ONLY_BUILTINS, toolInfo.builtinName)) {
    return true;
  }
  return toolInfo.readOnly === true && toolInfo.builtinName.indexOf('pebble_plugin_') === 0;
}

function schemaAllowedTypes(schema) {
  var types = [];
  var i;

  if (typeof schema.type === 'string') {
    return [schema.type];
  }
  if (isArrayValue(schema.type)) {
    for (i = 0; i < schema.type.length; i += 1) {
      if (typeof schema.type[i] === 'string') {
        types.push(schema.type[i]);
      }
    }
    return types;
  }
  if (schema.properties !== undefined || (isArrayValue(schema.required) && schema.required.length > 0)) {
    return ['object'];
  }
  return types;
}

function coerceScalarString(value, types) {
  var text = trimString(value);
  var number;

  if (!text || types.indexOf('string') !== -1) {
    return value;
  }
  if (types.indexOf('boolean') !== -1) {
    if (text === 'true') {
      return true;
    }
    if (text === 'false') {
      return false;
    }
  }
  if (types.indexOf('integer') !== -1 && /^-?(0|[1-9][0-9]*)$/.test(text)) {
    number = Number(text);
    if (isFinite(number) && Math.floor(number) === number && Math.abs(number) <= TOOL_VALIDATION_MAX_SAFE_INTEGER) {
      return number;
    }
  }
  if (types.indexOf('number') !== -1 && /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text)) {
    number = Number(text);
    if (isFinite(number)) {
      return number;
    }
  }
  return value;
}

function coerceJsonContainerString(value, types) {
  var wantsObject = types.indexOf('object') !== -1;
  var wantsArray = types.indexOf('array') !== -1;
  var text;
  var first;
  var parsed;

  if (typeof value !== 'string' || types.length === 0 || types.indexOf('string') !== -1) {
    return value;
  }
  if (!wantsObject && !wantsArray) {
    return value;
  }
  if (value.length > TOOL_VALIDATION_MAX_SIGNATURE_CHARS) {
    return value;
  }
  text = trimString(value);
  if (!text) {
    return value;
  }
  first = text.charAt(0);
  if (!((wantsObject && first === '{') || (wantsArray && first === '['))) {
    return value;
  }
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return value;
  }
  if (wantsObject && isObjectValue(parsed)) {
    return parsed;
  }
  if (wantsArray && isArrayValue(parsed)) {
    return parsed;
  }
  return value;
}

function copyOwnObject(value) {
  var copy = {};
  var key;

  for (key in value) {
    if (hasOwn(value, key)) {
      setOwnProperty(copy, key, value[key]);
    }
  }
  return copy;
}

function coercionWorkAvailable(state, key, depth) {
  if (state.aborted || depth > TOOL_VALIDATION_MAX_DEPTH) {
    state.aborted = true;
    return false;
  }
  if (key !== null) {
    state.properties += 1;
    if (state.properties > TOOL_VALIDATION_MAX_OBJECT_PROPERTIES) {
      state.aborted = true;
      return false;
    }
  }
  state.work += 1;
  if (state.work > TOOL_VALIDATION_MAX_WORK) {
    state.aborted = true;
    return false;
  }
  return true;
}

function coerceValue(value, schema, state, depth) {
  var originalValue = value;
  var types;
  var changed = false;
  var properties;
  var key;
  var child;
  var copy;
  var copyMade = false;
  var itemSchema;
  var i;
  var item;

  if (!isObjectValue(schema) || !coercionWorkAvailable(state, null, depth)) {
    return { value: value, changed: false };
  }
  types = schemaAllowedTypes(schema);
  if (typeof value === 'string') {
    value = coerceScalarString(value, types);
    if (value === originalValue) {
      value = coerceJsonContainerString(originalValue, types);
    }
    changed = value !== originalValue;
  }

  if (isObjectValue(value)) {
    properties = isObjectValue(schema.properties) ? schema.properties : null;
    if (!properties) {
      return { value: value, changed: changed };
    }
    for (key in value) {
      if (!hasOwn(value, key)) {
        continue;
      }
      if (!coercionWorkAvailable(state, key, depth + 1)) {
        return { value: copyMade ? copy : (changed ? value : originalValue), changed: changed };
      }
      if (!hasOwn(properties, key)) {
        continue;
      }
      child = coerceValue(value[key], properties[key], state, depth + 1);
      if (child.changed) {
        if (!copyMade) {
          copy = copyOwnObject(value);
          copyMade = true;
        }
        setOwnProperty(copy, key, child.value);
        changed = true;
      }
    }
    if (copyMade) {
      return { value: copy, changed: true };
    }
    return { value: value, changed: changed };
  }

  if (isArrayValue(value)) {
    itemSchema = schema.items;
    if (!isObjectValue(itemSchema)) {
      return { value: value, changed: changed };
    }
    if (value.length > TOOL_VALIDATION_MAX_WORK) {
      state.aborted = true;
      return { value: changed ? value : originalValue, changed: changed };
    }
    for (i = 0; i < value.length; i += 1) {
      if (!coercionWorkAvailable(state, null, depth + 1)) {
        return { value: copyMade ? copy : (changed ? value : originalValue), changed: changed };
      }
      item = coerceValue(value[i], itemSchema, state, depth + 1);
      if (item.changed) {
        if (!copyMade) {
          copy = value.slice();
          copyMade = true;
        }
        copy[i] = item.value;
        changed = true;
      }
    }
    if (copyMade) {
      return { value: copy, changed: true };
    }
    return { value: value, changed: changed };
  }

  return { value: value, changed: changed };
}

function coerceToolArgs(args, schema) {
  var result;

  if (!isObjectValue(args) || !isObjectValue(schema)) {
    return args;
  }
  result = coerceValue(args, schema, { work: 0, properties: 0, aborted: false }, 0);
  return result.value;
}

module.exports = {
  validateToolArgs: validateToolArgs,
  coerceToolArgs: coerceToolArgs,
  allowsArgumentCoercion: allowsArgumentCoercion
};
