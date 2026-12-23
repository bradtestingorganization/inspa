import { expect, it } from "vitest";
import { canvasApi } from "./canvas.js";
import type { Http } from "./http.js";

it("saves of a drawing go one at a time, also after one that failed", async () => {
  const sent: string[] = [];
  const answers: Array<(ok: boolean) => void> = [];
  const call = (_: string, init?: RequestInit) => {
    sent.push(String(init?.body));
    return new Promise((ok, no) => answers.push((worked) => (worked ? ok({}) : no(new Error("busy")))));
  };
  const api = canvasApi({ base: "", call } as unknown as Http);
  const first = api.saveDraftScene!("old").catch((e: Error) => e.message);
  const second = api.saveDraftScene!("new");
  await Promise.resolve();
  expect(sent).toEqual(['{"scene":"old"}']);
  answers[0]!(false);
  expect(await first).toBe("busy");
  await Promise.resolve();
  expect(sent).toEqual(['{"scene":"old"}', '{"scene":"new"}']);
  answers[1]!(true);
  await second;
});
