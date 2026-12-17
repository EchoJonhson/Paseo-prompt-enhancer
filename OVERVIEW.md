Prompt Enhancer is a Paseo plugin based on Bots. Click ◇ in a Paseo or Bots composer to rewrite a draft or clarify important details first. Review, edit or copy the result. Accept replaces only the draft. You decide when to send it.

## Choose a mode

- **Quick** rewrites the text without reading workspace files, conversation history or public sources. Use text-only Quick when the composer cannot be linked to an enabled project.
- **Smart** asks about decisions that would change the result. For example, when you ask to export orders, it may ask whether to include the current page or all filtered orders.
- **Deep** lets you discuss scope, constraints and acceptance criteria over several turns before generating a preview.

## Set up the model and project

Requires Paseo 0.18.0 or later. Composer controls depend on client support. Managed Git installs use Node.js and npm on the host to prepare production dependencies from the lockfile.

Open **Prompt Architect settings** in the Command Center. The optimizer follows the template by default. It can also use a separate local Claude Code or Codex CLI, or a direct API compatible with OpenAI Responses, Chat Completions or Anthropic Messages. A connection test sends a small request that may incur a charge. The optimizer connection only affects ◇.

Projects start disabled. Enable a project to use contextual modes or open a separate Prompt Architect conversation for each workspace. Enabled projects share the host template.

## Data and permissions

The selected model service or proxy receives your draft, refinement answers, instructions and any selected context. Smart and Deep may include excerpts from the workspace README.md and AGENTS.md, up to three reviewed skills and, when relevant and enabled, up to four recent messages from the current conversation. Optional version checks query the npm registry with predefined package names. You can disable history and version checks separately. Remove secrets before optimizing.

The plugin can read the daemon account’s Codex config.toml or Claude Code settings.json and use supported endpoint and credential settings. Direct API mode uses a session key cleared on plugin reload or daemon restart, or a key and matching base URL supplied by the daemon. A key bound to a complete generation endpoint cannot be used to list models.

Prompt Enhancer includes Bots features such as memory, teams, routines and tools. Bot chats use their own provider and permissions. Approved tools may run commands or contact external services, including connected apps through Composio. Scheduled routines can run while the daemon is active even if the app is closed.

The plugin stores its settings and data on the host under `paseo-prompt-enhancer`. It does not migrate existing `paseo-bots` data. This fork is based on Paseo Bots 0.6.0 by Ondrej Rehacek, under the MIT license.
