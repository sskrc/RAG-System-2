// A worker that tries what the policy decides: building code from a string,
// and compiling WebAssembly. It reports; it does not play.
const result = {};
try { new Function('return 1')(); result.newFunction = 'allowed'; } catch (error) { result.newFunction = `blocked: ${error.name}`; }
try { eval('1'); result.eval = 'allowed'; } catch (error) { result.eval = `blocked: ${error.name}`; }
// The smallest valid module: the magic, the version.
try { await WebAssembly.compile(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])); result.wasmCompile = 'allowed'; } catch (error) { result.wasmCompile = `blocked: ${error.name}`; }
self.postMessage(result);
