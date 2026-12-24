/** What the skills screens ask of Inspa (packages/cli/src/skills-api.ts). */

export interface Skill {
  name: string;
  description: string;
  /** `team`: under `inspa/extensions`. */
  source: "project" | "team";
  /** Its folder in the project. */
  dir: string;
}

/** A skill that can be added. */
export interface FoundSkill {
  name: string;
  /** `owner/repo` on GitHub. */
  from: string;
  path?: string;
  ref?: string;
  /** How many times skills.sh counted it being added. */
  installs?: number;
}

export interface SkillLook {
  name: string;
  description: string;
  /** Its instructions. */
  text: string;
  /** How many files come with it. */
  files: number;
  path: string;
  /** Which version was shown: only that one is added. */
  rev: string;
}

export interface ExtrasApi {
  skills(): Promise<Skill[]>;
  skillText(dir: string): Promise<string>;
  /** Words to search, or a link. */
  findSkills(q: string, signal?: AbortSignal): Promise<FoundSkill[]>;
  lookAtSkill(skill: FoundSkill, signal?: AbortSignal): Promise<SkillLook>;
  addSkill(skill: FoundSkill, look: SkillLook): Promise<{ message: string }>;
  /** Without `dir` it is a new one. */
  saveSkill(skill: { dir?: string; name: string; description: string; text: string }): Promise<{ message: string }>;
  removeSkill(dir: string): Promise<{ message: string }>;
}

export function createExtrasApi(fetchImpl: typeof fetch = (...a) => fetch(...a)): ExtrasApi {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetchImpl(`/api/${path}`, init).catch((e: unknown) => {
      if (init?.signal?.aborted) throw e;
      throw new Error("Inspa isn't answering. Quit Inspa and start it again.");
    });
    const reply = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok || !reply) throw new Error(reply?.error ?? `Something went wrong (${res.status}). Try again.`);
    return reply;
  };
  const post = <T>(path: string, body: unknown) =>
    call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    skills: () => call<{ skills: Skill[] }>("skills").then((r) => r.skills),
    skillText: (dir) => call<{ text: string }>(`skills/text?dir=${encodeURIComponent(dir)}`).then((r) => r.text),
    findSkills: (q, signal) =>
      call<{ skills: FoundSkill[] }>(`skills/find?q=${encodeURIComponent(q)}`, { ...(signal ? { signal } : {}) }).then((r) => r.skills),
    lookAtSkill: ({ from, name, path, ref }, signal) =>
      call(`skills/look?${new URLSearchParams({ from, name, ...(path !== undefined ? { path } : {}), ...(ref ? { ref } : {}) })}`, {
        ...(signal ? { signal } : {}),
      }),
    addSkill: ({ from, ref }, { path, rev }) => post("skills/add", { from, path, rev, ...(ref ? { ref } : {}) }),
    saveSkill: (skill) => post("skills/save", skill),
    removeSkill: (dir) => post("skills/remove", { dir }),
  };
}
