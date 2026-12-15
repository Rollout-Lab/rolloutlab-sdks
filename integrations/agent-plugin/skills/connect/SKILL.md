---
name: connect
description: "Connect this agent and repo to Rollout Lab. Use when the Rollout Lab tools are missing or say \"Not logged in\", or when the user asks to set up Rollout Lab in this repo."
---

# Connect to Rollout Lab

1. Call `whoami`. If it works, say who you're signed in as, the org and plan, then go to step 3.
2. If the `rolloutlab` tools are missing or `whoami` asks for sign-in, tell the user how to connect:
   - Claude Code: "Run `/mcp`, pick **rolloutlab** and choose **Authenticate**. A browser opens; sign in and click Allow."
   - Claude desktop, claude.ai or Cowork: "Open **Customize > Plugins > Rollout Lab > Connectors** and connect
     **rolloutlab**. Sign in and click Allow."
   Then stop and wait. Never ask for a token in the chat and never write one to a file.
3. Pick the project. Read `.rolloutlab.json` at the repo root if it exists and use its `project`.
   If there isn't one, call `list_projects`. One project: use it. Several: ask which. None: offer
   `create_project` with a key based on the repo name.
4. If `.rolloutlab.json` is missing, write it (project and environment only, never a token):
   ```json
   { "project": "<key>", "environment": "development" }
   ```
5. Call `get_agent_policy` and tell the user in one line what agents may change here
   (for example "Dev and int: yes. Production: needs approval.").
