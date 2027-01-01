/**
 * What the page says when its words could not be read (i18n.ts): with no
 * catalog to ask, in both languages, instead of the keys.
 */
const WordsMissing = () => (
  <div className="status-pane status-pane--stacked status-pane--padded" role="alert">
    <p>画面の文言を読み込めませんでした。通信を確かめて、読み込み直してください。</p>
    <p lang="en">The words of this page could not be loaded. Check the connection and reload.</p>
    <button type="button" className="glass" onClick={() => window.location.reload()}>読み込み直す / Reload</button>
  </div>
);

export default WordsMissing;
