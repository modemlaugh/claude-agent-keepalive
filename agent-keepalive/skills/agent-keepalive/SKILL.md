---
name: agent-keepalive
description: Advice on the prompt cache lifetime, from the numbers in this computer's session logs.
disable-model-invocation: true
argument-hint: "optimize [days]"
---
The user typed `/agent-keepalive`. The words after it: $ARGUMENTS

## Which command

- The first word is exactly `optimize`: follow the steps below.
- No word, or any other first word: say that `/agent-keepalive optimize [days]` reads the numbers in this computer's session logs, says for each kind of run which prompt cache lifetime would have cost least, and changes the setting if the user says yes. Call no tool. Stop.

The second word is the number of days. With no second word, leave `days` out (the tool takes 30). If it is not a whole number from 1 to 365, say that range and stop.

## The tool

Every step uses `mcp__agent-keepalive__optimize`. If it is not in your list of tools, look for it with ToolSearch (`select:mcp__agent-keepalive__optimize`). If it is not there either, tell the user to type the command again, and that the plugin needs Claude Code 2.1.339 or later. Then stop.

When the tool refuses a call, tell the user why in plain words. Do not work around it, and do not read the session logs in any other way.

## Steps

1. Call the tool with `action: "look"`, and `days` as a number if the user gave one. This opens no log.
2. Tell the user, in your reply:
   - how many logs there are and how large they are;
   - what the plugin takes from them: times, token counts, model names, message ids, the project folder, how the run was started, and whether a helper made the request. It takes no text of a message;
   - what of it reaches you: a report with counts, token sums, percentages, the cache settings with their values and sources, the path of the user's settings file, and the paths of at most five project folders for each of the two groups of headless runs (`claude -p` and the Agent SDK), with the home folder written as `~`. The plugin sends nothing anywhere else.

   Ask if the plugin may read them. Ask in the text of your reply and end your turn: do not use a question tool, because its answer does not count as an OK. If there are no logs, say so and stop.
3. Go on only after a clear yes. On a no, stop. On anything else, answer it and ask again. If the user wants another number of days, call `look` again with that number and go back to step 2.
4. Call the tool with `action: "analyze"`. Show the user the whole report: the table, every recommendation with its lines, and what the report cannot see. Add no number of your own.
5. If the report has a line that starts with `The change:` and names the user's settings file, show the exact line and the file, and ask if you should make that change. If there are two, ask about both. If there is none, stop here. Never offer a change that the report does not offer.
6. Only after a yes, edit that file with your file tool. Read it first. Set that one key, and leave everything else as it is. If there is no such file, make one with only that key. `~` in the path is the user's home folder.
7. Call the tool with `action: "settings"`, and tell the user which value is in force now. If it is not the new value, say what decides instead. Do not change another file.

For headless runs the report names a line, `CLAUDE_CODE_PROMPT_CACHE_TTL=...`, for what starts those runs. Tell the user the line. Do not look for the script that starts them unless the user asks.
