# PPTSD

[繁體中文](README.md) | English

**Let AI build your slides, with your approval at every step.** PPTSD is a desktop app for making presentations. The AI asks questions first, then proposes a storyline and a plan for each slide. It makes the pptx only after you agree. To change something, select it on the slide and write a comment.

![Commenting on a slide title](docs/images/en-review.png)

> **The app's interface is in English and Traditional Chinese, but the AI currently replies and writes slides in Traditional Chinese only.**
>
> This is a 0.1.0 test version. There is no installer yet, so you run it from source. It has been tried on an Apple silicon Mac and has not been tested on Windows.

## How it works

```
Kickoff questions → Storyline → Ghost deck → [you approve] → Sample slides → Final deck
```

A ghost deck is a draft with only the titles, key points and planned charts. You settle the content before the layout, so you don't find out that the direction was wrong after every slide is done. Until you approve the ghost deck, the app blocks the AI from creating a pptx.

| 1. Answer questions | 2. Check the plan for each slide | 3. See what the AI changed |
|---|---|---|
| ![Kickoff questions](docs/images/en-questions.png) | ![Ghost deck with title, chart and points](docs/images/en-ghostdeck.png) | ![Result for each comment](docs/images/en-results.png) |

- **Every comment is tracked.** After a revision, each comment shows whether it was changed, partly changed, or not changed and why.
- **Versions are kept.** Each round is saved, up to the latest 10 per file. You can restore an older version or compare the two side by side.
- **Missing data is marked TBD.** Slides that still need data are listed before you approve or export.
- **It reads what you have.** Word, Excel and older pptx files are converted to text for the AI.

The deck in the screenshots is a made-up example and was not written by a real AI model.

## Install (Mac)

You need [Node.js](https://nodejs.org/) 22.12 or later, Git and Python 3. Slide previews also need [LibreOffice](https://www.libreoffice.org/). Without it, slides are shown as wireframes.

```bash
git clone https://github.com/jeffj0712/pptsd.git
cd pptsd/app
npm install
npm start
```

In the app, open Settings, enter your connection details and test the connection. Then follow the prompts on the same page to install any missing Python packages. The [full guide](app/README.md) is in Traditional Chinese.

## AI account

- **A Claude API key** from the [Claude Console](https://platform.claude.com/), billed by usage. Claude subscriptions such as Pro and Max can't be used here.
- **Or a service from your company**: enter its URL, API key and model name. The endpoint must support the Claude format (`/v1/messages`).

## Your data

- Your decks and source files stay on your computer. While it works, the AI reads the deck folder, and what it reads is sent to the AI service that you set up.
- The operating system encrypts your API key. It is never written to the deck folder.
- The AI asks before it runs a command, unless you turn that off. Once you allow it, the command runs with your account's permissions and is not sandboxed.

See [SECURITY.md](SECURITY.md) for details and known limits.

## Use it in Claude Code

The workflow behind PPTSD is called deck-kit. You can also install it on its own as a Claude Code plugin:

```
claude plugin marketplace add jeffj0712/pptsd
claude plugin install deck-kit@jeffj-deck-kit
```

The [plugin guide](plugins/deck-kit/README.md) is in Traditional Chinese.

## Report a problem

Open an [issue](https://github.com/jeffj0712/pptsd/issues). Please don't include API keys or confidential slides. Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

The code in this repository is licensed under the [Apache License 2.0](LICENSE). The Claude Agent SDK that the desktop app uses belongs to Anthropic. It is subject to [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) and is not covered by this license.

PPTSD is an independent project. It is not a product of Anthropic or Microsoft, and neither company endorses it.
