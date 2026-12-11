// Stand-in for MediaPipe's vision_bundle.mjs: the "AI" returns the simulated sailor (window.__simDetect).
export const FilesetResolver = {
  async forVisionTasks(base) { return { wasmLoaderPath: `${base}/vision_wasm_internal.js`, wasmBinaryPath: `${base}/vision_wasm_internal.wasm` }; },
};
export const PoseLandmarker = {
  async createFromOptions() {
    return {
      detectForVideo(input, ts) {
        const r = window.__simDetect ? window.__simDetect(ts) : null;
        return r ? { landmarks: [r.lm], worldLandmarks: [r.w3] } : { landmarks: [], worldLandmarks: [] };
      },
      setOptions() {}, close() {},
    };
  },
};
