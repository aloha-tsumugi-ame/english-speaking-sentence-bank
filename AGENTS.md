# AGENTS.md

このリポジトリのルールは `CLAUDE.md` にまとめている。Codex も同じルールに従う。

- Sentence List や Full Feedback を受け取ったときの手順: `.claude/skills/add-sentences/SKILL.md`
- 原文（`data/sentence-bank.json`）は ChatGPT が作成したものだけを登録する。作成・添削しない。
- 応用問題は `data/exercises.json` に、`createdBy: "codex"` を付けて分けて管理する。
- 変更後は `node scripts/build.mjs` で生成・検証してから、コミットして `main` へ push する。
