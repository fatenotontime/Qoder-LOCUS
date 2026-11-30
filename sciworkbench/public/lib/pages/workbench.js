import { esc } from "../views.js";
import { sourceTitle } from "../research-database.js";

export function literatureDeskHtml(state, ui) {
  const papers = state.papers.filter((paper) => !ui.topicId || paper.topicIds.includes(ui.topicId) || !paper.topicIds.length);
  const size = 9;
  const cabinet = (items) => '<div class="bookcase"><img src="/assets/paper/workbench/bookcase-three.webp" class="bookcase-art" alt="">' +
    Array.from({ length: 3 }, (_, tier) => '<div class="bookcase-bay" data-bay="' + (tier + 1) + '">' +
      items.slice(tier * size, (tier + 1) * size).map((paper, index) =>
        '<button type="button" class="cabinet-book" data-open-paper="' + esc(paper.id) + '" data-binding="' + (index % 3) +
        '" title="' + esc(paper.title) + '" aria-label="' + esc(paper.title) + '"><span class="cabinet-book-title">' + esc(paper.title) +
        '</span><small>' + esc([paper.authors?.[0]?.split(" ").at(-1), paper.year].filter(Boolean).join(" · ")) + '</small></button>').join("") +
      '</div>').join("") + '</div>';
  const cases = Array.from({ length: Math.max(1, Math.ceil(papers.length / (size * 3))) },
    (_, index) => cabinet(papers.slice(index * size * 3, (index + 1) * size * 3)));
  return '<section class="literature-bookshelf"><header><h2>文献书柜</h2>' +
    '<button type="button" data-workbench-link="papers">管理论文</button></header>' + cases.join("") +
    (papers.length ? "" : '<p class="hint">当前课题暂无论文。</p>') + '</section>';
}

export function databaseTablesHtml(state, topicId) {
  const assets = new Map(state.assets.filter((asset) => !topicId || asset.topicId === topicId).map((asset) => [asset.id, asset]));
  const tables = state.tables.filter((table) => assets.has(table.assetId));
  if (!tables.length) return '<p class="hint">当前课题暂无数据表。</p>';
  return '<h3>课题原表</h3><ul class="workbench-database-list">' + tables.map((table) =>
    '<li><button type="button" data-database-table="' + esc(table.id) + '"><strong>' + esc(table.name ? sourceTitle(table) : assets.get(table.assetId).name) +
    '</strong><small>' + table.rows.length + ' 行</small></button></li>').join("") + '</ul>';
}
