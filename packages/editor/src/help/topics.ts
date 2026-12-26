/** What Help says. Each answer holds for any app, in the words the screens use. `⌘` is Ctrl on Windows and Linux. */
export interface Topic {
  q: string;
  a: string;
}

export const TOPICS: ReadonlyArray<{ title: string; topics: readonly Topic[] }> = [
  {
    title: "Changing your app",
    topics: [
      {
        q: "Change something by asking",
        a: "Write what you want in the message box and send it. To change one thing only, choose Edit, click it on the page, then write. Send with ⌘↵ to get three versions to pick from.",
      },
      {
        q: "Change something by hand",
        a: "Choose Edit at the bottom and click anything on a page. The panel on the right has its size, font, text, colors and, for a picture, Swap. Double-click words on the page to rewrite them. Each change is saved as you make it.",
      },
      {
        q: "Take a change back",
        a: "⌘Z undoes the last change. History, in the bar on the left, lists every change and can go back to any of them.",
      },
      {
        q: "What happens to my original app",
        a: "In an app you opened, your first change starts a design: a copy to work in. The original stays as it is, and you can switch between them by the design's name at the top. A project you started in Inspa changes directly.",
      },
      {
        q: "Get my changes out",
        a: "Export, at the top right, has every way out: a pull request on GitHub for your team to review, a picture, the changes, or the code. To have a design in your app's own files, open the design's name at the top and choose Put in app.",
      },
    ],
  },
  {
    title: "When something is wrong",
    topics: [
      {
        q: "My app doesn't start",
        a: "Read the last lines it printed: they usually name what is missing. Most often its packages aren't installed, or it needs settings from a .env file. Copy for your agent gives the whole message to your coding agent.",
      },
      {
        q: "A page is empty or shows an error",
        a: "The page is your real app, so it needs what the app needs, such as a server that is running or someone signed in. Sign in on the page itself, or ask in the chat for sample data.",
      },
      {
        q: "The chat doesn't answer",
        a: "The chat runs on your own Claude Code or Codex plan. Open Settings, then LLM connectors and GitHub, to see if it is signed in.",
      },
      {
        q: "I can't create a pull request",
        a: "Open Settings, then LLM connectors and GitHub, to see if GitHub is connected. The project also has to be on GitHub. If it is only on this computer, open Export and choose Put this project on GitHub.",
      },
    ],
  },
];
