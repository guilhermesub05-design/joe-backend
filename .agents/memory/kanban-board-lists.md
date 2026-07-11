---
name: Customizable Kanban board lists
description: How the Trello-style customizable pipeline (board_lists) works and why the legacy estagio enum is kept in sync.
---

The Kanban is fully customizable (Trello-style), not the old fixed 4-stage funnel.

- `board_lists` table (per-owner: id, title, color, position, is_won) is the source of truth for columns. GET /api/board/lists lazily seeds 8 defaults per portal on first load AND migrates existing leads by their old `estagio` into the matching default list. Idempotent.
- Leads gained `list_id` + `position`. Cards drag between lists via `POST /api/leads/move {id, list_id, ordered_ids}`.
- The old Voltar/Avançar buttons are removed; movement is HTML5 drag-and-drop only.
- List CRUD (POST/PUT/DELETE /board/lists, PUT /board/lists-reorder) is admin/gestor only (canManage). Delete refuses the last list and moves its cards to another list first.

**Why keep the legacy `estagio` enum:** analytics and older code still read it. On every move/create, estagio is synced: a card in an `is_won` list → `estagio='ganho'`, otherwise `prospeccao`. Analytics "won" now derives from is_won lists (fallback to estagio==='ganho' when a portal has no lists yet). /analytics/funnel returns list-based rows {list_id,title,color,is_won,count,valor_total}, falling back to the legacy 4-estagio shape only when no lists exist.

**How to apply:** never drop the estagio column; any new won/lost logic must respect is_won lists first and fall back to estagio for list-less portals. Frontend funnels (dashboard + analytics) consume /analytics/funnel rows, not a hardcoded STAGES list.
