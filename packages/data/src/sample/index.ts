/** Sample data: a whole app's made-up answers with no backend. */
export { dataCall } from "./data-call.js";
export { sampleAsk, sampleReadingPrompt, sampleWritingPrompt, takeRead, takeWritten, unknownRequests } from "./write.js";
export { createSample, type SampleAnswer, type SampleLook, type SampleModel, type SampleSession, type SampleState, type SampleTable } from "./engine.js";
export {
  createSampleReader,
  makeSampleModel,
  readSampleModel,
  refreshSampleModel,
  sampleDirOf,
  sampleOn,
  samplePaths,
  sampleVersion,
  setSampleOn,
  writeSampleModel,
} from "./store.js";
