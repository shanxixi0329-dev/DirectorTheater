'use strict';

const previewStyle = '<style>' + [
  'html{overflow-y:auto;scroll-padding:14px;overscroll-behavior:contain}',
  '*{box-sizing:border-box}',
  'body{min-width:0;overflow-wrap:anywhere}',
  '.wrap{width:100%;padding:clamp(12px,2.5vw,26px)}',
  '.cards,.hero,.why-grid{align-items:stretch}',
  '.card,.hbox,.why{min-width:min(132px,100%)}',
  '.card-v{font-variant-numeric:tabular-nums}',
  '.dt-report-table{max-width:100%;overflow:auto;margin-block:8px}',
  '.dt-report-table:focus-visible{outline:2px solid #267855;outline-offset:2px}',
  '.dt-report-table table{margin:0;overflow:visible}',
  '#tbl{min-width:650px}',
  'footer{padding-bottom:10px}',
  '@media(max-width:720px){.card,.hbox{padding:10px}.note-box,.detail,.sec{padding:12px}.dt-report-table :is(th,td){padding:7px 6px}}'
].join('\n') + '</style>';

const previewScript = String.raw`<script>
(() => {
  for (const table of document.querySelectorAll('table')) {
    const region = document.createElement('div');
    region.className = 'dt-report-table';
    region.tabIndex = 0;
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', table.id === 'tbl' ? '初审结果表' : '分季规划表');
    table.before(region);
    region.append(table);
  }
  const rows = [...document.querySelectorAll('#tbl tbody tr[data-q]')];
  const quadrantCard = [...document.querySelectorAll('.card-l')].find(label => label.textContent.trim() === '象限');
  const metrics = quadrantCard?.parentElement.querySelector('.card-v');
  if (metrics && rows.length) {
    metrics.textContent = ['抢', '重改', '走量', '弃'].map(kind => kind + rows.filter(row => row.dataset.q === kind).length).join(' ');
  }
  const filters = [...document.querySelectorAll('.filters button')];
  if (typeof flt === 'function' && filters.length && !filters.some(button => button.textContent.trim() === '走量')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '走量';
    button.addEventListener('click', () => flt(button, 'q', '走量'));
    (filters.find(button => button.textContent.trim() === '弃') || filters[0]).before(button);
  }
  if (window.parent === window) return;
  const send = action => window.parent.postMessage({
    type: 'director-screening-preview', action, file: decodeURIComponent(location.pathname.split('/').pop() || '')
  }, '*');
  send('loaded');
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) send('back');
  });
})();
</script>`;

function formatReportPreview(html) {
  const styled = /<\/head\s*>/i.test(html) ? html.replace(/<\/head\s*>/i, closing => previewStyle + closing) : previewStyle + html;
  return /<\/body\s*>/i.test(styled) ? styled.replace(/<\/body\s*>/i, closing => previewScript + closing) : styled + previewScript;
}

module.exports = { formatReportPreview };
