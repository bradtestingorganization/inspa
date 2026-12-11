// moved to @inspa/agents (#200, part 2): FakeAgent's open runs (src/fake-open.ts). fake.ts and the tests keep
// importing "./fake-open.js"; part 3 drops this file once they import @inspa/agents themselves.
export { FAKE_OPEN_LINE, fakeOpenEdit, fakeOpenPlan } from "@inspa/agents";
