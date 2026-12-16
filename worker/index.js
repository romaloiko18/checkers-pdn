// Cloudflare Worker: starts the `bot` workflow in GitHub on a reliable schedule
// (GitHub's own cron skips most runs). Secret: GITHUB_TOKEN — fine-grained token,
// repository checkers-pdn only, permission "Actions: read and write".

const DISPATCH_URL =
  'https://api.github.com/repos/romaloiko18/checkers-pdn/actions/workflows/bot.yml/dispatches';

async function startBot(env) {
  if (!env.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN is not set');
  }
  const response = await fetch(DISPATCH_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'checkers-pdn-trigger',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status}`);
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(startBot(env));
  },

  // No public trigger: opening the Worker's address does nothing.
  async fetch() {
    return new Response('ok');
  },
};
