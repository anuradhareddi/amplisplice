import { phase1, phase2 } from "./sample.js";

let modules = null;
const states = new Map();

async function load(name) {
  try { return await WebAssembly.compileStreaming(fetch(name)); }
  catch { return WebAssembly.compile(await (await fetch(name)).arrayBuffer()); }
}

onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (!modules) modules = { fqprep: await load("fqprep.wasm"), minimap2: await load("minimap2.wasm") };
    if (type === "phase1") {
      const { job } = e.data;
      const r = await phase1(job, modules, (m) => postMessage({ id, log: m }));
      states.set(job.sample, r.state);
      postMessage({ id, result: r.result });
    } else if (type === "phase2") {
      const r = await phase2(states.get(e.data.sample), e.data.ids, e.data.list);
      states.delete(e.data.sample);
      postMessage({ id, result: r });
    }
  } catch (err) {
    postMessage({ id, error: err && err.message ? err.message : String(err) });
  }
};
