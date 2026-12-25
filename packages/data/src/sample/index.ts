/** Sample data: a whole app's made-up answers with no backend. */
export { dataCall } from "./data-call.js";
export { sampleAsk, sampleReadingPrompt, sampleWritingPrompt, takeRead, takeWritten, unknownRequests } from "./write.js";
export {
  createSample,
  PLACE,
  type SampleAnswer,
  type SampleLook,
  type SampleModel,
  type SampleSession,
  type SampleShape,
  type SampleState,
  type SampleTable,
} from "./engine.js";
export { CLERK_ORG, CLERK_SESSION, CLERK_USER, clerkBackend, clerkFrontend } from "./clerk.js";
export { SAMPLE_PERSON, SAMPLE_TEAM, sampleToken } from "./person.js";
export { sampleRedis } from "./redis.js";
export { serviceAnswer, supabaseSession } from "./services.js";
export {
  learnShapes,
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
  writeSampleTables,
} from "./store.js";
