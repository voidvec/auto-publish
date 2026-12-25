/**
 * Minimal zero-dependency CLI argument parser supporting:
 *   - Subcommands: reconcile, mcp
 *   - Flags: --markdown, --account, --mode draft|publish, --writer mock|live,
 *            --dry-run, --no-dry-run, --force, --confirm-publish, --sync-taxonomy,
 *            --taxonomy, --ledger, --config, --transport stdio, --fingerprint,
 *            --resolution, --remote-id, --note, --title, --category, --tags,
 *            --brief, --cover, --help, --version
 *
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  /** @type {Record<string, any>} */
  const parsed = {
    command: 'publish',
    markdown: null,
    account: null,
    mode: null,
    writer: null,
    dryRun: null,
    force: false,
    confirmPublish: false,
    syncTaxonomy: false,
    taxonomy: null,
    ledger: null,
    config: null,
    transport: 'stdio',
    fingerprint: null,
    resolution: null,
    remoteId: null,
    note: null,
    title: null,
    category: null,
    tags: null,
    brief: null,
    cover: null,
    help: false,
    version: false,
  };

  let i = 0;
  if (args[0] === 'reconcile' || args[0] === 'mcp') {
    parsed.command = args[0];
    i = 1;
  }

  for (; i < args.length; i++) {
    const token = args[i];
    if (token === '--help' || token === '-h') {
      parsed.help = true;
    } else if (token === '--version' || token === '-v') {
      parsed.version = true;
    } else if (token === '--dry-run') {
      parsed.dryRun = true;
    } else if (token === '--no-dry-run') {
      parsed.dryRun = false;
    } else if (token === '--force') {
      parsed.force = true;
    } else if (token === '--confirm-publish') {
      parsed.confirmPublish = true;
    } else if (token === '--sync-taxonomy') {
      parsed.syncTaxonomy = true;
    } else if (token === '--markdown' || token === '-m') {
      parsed.markdown = args[++i] ?? null;
    } else if (token.startsWith('--markdown=')) {
      parsed.markdown = token.slice('--markdown='.length);
    } else if (token === '--account' || token === '-a') {
      parsed.account = args[++i] ?? null;
    } else if (token.startsWith('--account=')) {
      parsed.account = token.slice('--account='.length);
    } else if (token === '--mode') {
      parsed.mode = args[++i] ?? null;
    } else if (token.startsWith('--mode=')) {
      parsed.mode = token.slice('--mode='.length);
    } else if (token === '--writer') {
      parsed.writer = args[++i] ?? null;
    } else if (token.startsWith('--writer=')) {
      parsed.writer = token.slice('--writer='.length);
    } else if (token === '--taxonomy') {
      parsed.taxonomy = args[++i] ?? null;
    } else if (token.startsWith('--taxonomy=')) {
      parsed.taxonomy = token.slice('--taxonomy='.length);
    } else if (token === '--ledger') {
      parsed.ledger = args[++i] ?? null;
    } else if (token.startsWith('--ledger=')) {
      parsed.ledger = token.slice('--ledger='.length);
    } else if (token === '--config') {
      parsed.config = args[++i] ?? null;
    } else if (token.startsWith('--config=')) {
      parsed.config = token.slice('--config='.length);
    } else if (token === '--transport') {
      parsed.transport = args[++i] ?? 'stdio';
    } else if (token.startsWith('--transport=')) {
      parsed.transport = token.slice('--transport='.length);
    } else if (token === '--fingerprint') {
      parsed.fingerprint = args[++i] ?? null;
    } else if (token.startsWith('--fingerprint=')) {
      parsed.fingerprint = token.slice('--fingerprint='.length);
    } else if (token === '--resolution') {
      parsed.resolution = args[++i] ?? null;
    } else if (token.startsWith('--resolution=')) {
      parsed.resolution = token.slice('--resolution='.length);
    } else if (token === '--remote-id') {
      parsed.remoteId = args[++i] ?? null;
    } else if (token.startsWith('--remote-id=')) {
      parsed.remoteId = token.slice('--remote-id='.length);
    } else if (token === '--note') {
      parsed.note = args[++i] ?? null;
    } else if (token.startsWith('--note=')) {
      parsed.note = token.slice('--note='.length);
    } else if (token === '--title') {
      parsed.title = args[++i] ?? null;
    } else if (token.startsWith('--title=')) {
      parsed.title = token.slice('--title='.length);
    } else if (token === '--category') {
      parsed.category = args[++i] ?? null;
    } else if (token.startsWith('--category=')) {
      parsed.category = token.slice('--category='.length);
    } else if (token === '--tags') {
      parsed.tags = args[++i] ?? null;
    } else if (token.startsWith('--tags=')) {
      parsed.tags = token.slice('--tags='.length);
    } else if (token === '--brief') {
      parsed.brief = args[++i] ?? null;
    } else if (token.startsWith('--brief=')) {
      parsed.brief = token.slice('--brief='.length);
    } else if (token === '--cover') {
      parsed.cover = args[++i] ?? null;
    } else if (token.startsWith('--cover=')) {
      parsed.cover = token.slice('--cover='.length);
    }
  }

  return parsed;
}
