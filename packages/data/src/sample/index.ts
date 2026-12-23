/** Sample data: a whole app's made-up answers with no backend. */
export { dataCall } from "./data-call.js";
export { createSample, type SampleAnswer, type SampleModel, type SampleSession, type SampleState, type SampleTable } from "./engine.js";
export {
  createSampleReader,
  makeSampleModel,
  readAppForSample,
  readSampleModel,
  sampleDirOf,
  sampleOn,
  samplePaths,
  sampleVersion,
  setSampleOn,
  writeSampleModel,
} from "./store.js";
