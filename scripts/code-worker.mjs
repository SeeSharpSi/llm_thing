import { Host, Runtime } from 'psychoscript';

const limits = { timeoutMs: 250, maxOutputBytes: 6000, maxValueDepth: 20 };
let pending;
let catalog;

function invoke(name, args) {
  if (pending) throw Host.fail('Busy', 'Await each tool before calling another.');
  if (args.length > 1 || (args.length && (!args[0] || typeof args[0] !== 'object' || Array.isArray(args[0])))) {
    throw Host.fail('Arguments', 'Expected one input object.');
  }
  const input = args[0] || {};
  if (JSON.stringify(input).length > 12000) throw Host.fail('Arguments', 'Input too large.');
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    self.postMessage({ type: 'call', name, input });
  });
}

function globals() {
  const tools = Object.create(null);
  for (const item of catalog) {
    tools[item.name] = Host.fn(args => invoke(item.name, args), { type: 'async' });
  }
  return {
    tools,
    search: Host.fn(([query = '', offset = 0]) => {
      const term = String(query).toLowerCase();
      const matches = catalog.filter(item => (item.name + ' ' + item.description).toLowerCase().includes(term));
      const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
      return { total: matches.length, items: matches.slice(start, start + 5) };
    })
  };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'reply') {
      const call = pending;
      pending = null;
      if (data.error) call.reject(Host.fail('ToolError', data.error));
      else call.resolve(data.value);
      return;
    }
    if (data.type === 'init') {
      catalog = data.catalog;
      const probe = await Runtime.make({ limits, globals }).execute('return search("").total');
      self.postMessage({ type: 'ready', ok: probe.ok && probe.value === catalog.length });
      return;
    }
    const result = await Runtime.make({ limits, globals }).execute(data.code);
    self.postMessage(result.ok
      ? { type: 'done', result: JSON.stringify(result.value) ?? 'null' }
      : { type: 'done', error: result.error.message.slice(0, 1000) });
  } catch {
    self.postMessage({ type: 'failed' });
  }
};
