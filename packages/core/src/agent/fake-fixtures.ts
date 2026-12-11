// moved to @inspa/agents (#200, part 2): the fake agent's "Generate sample data" fixtures (src/fake-fixtures.ts).
// fake.ts keeps importing "./fake-fixtures.js"; part 3 drops this file once it imports @inspa/agents itself.
export { FIXTURES_BRIEF_TAG, type FixturesBrief, parseFixturesBrief, sampleOf, writeFakeFixtures } from "@inspa/agents";
