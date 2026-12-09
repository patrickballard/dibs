# Dibs

**Every group chat has a memecoin expert. Dibs makes them prove it.**

Dibs is a fantasy draft for long-tail Solana memecoins, built to be played with friends. Send a challenge link, take turns calling dibs on five coins from today's slate (once a coin is claimed, it's theirs), lock both lineups onchain with your wallets, then watch the real prices settle it in a 45-second race. The result is a link that unfurls in any chat, with a receipt for every point.

No money, no betting, no tokens: just picks, receipts and bragging rights. Built for the Solana Seeker (Android) with Expo, Mobile Wallet Adapter and CoinGecko's onchain API.

<p>
  <img src="docs/screens/09-friend-draft.png" width="200" alt="Draft room: you're on the clock, with scouting rows for each coin">
  <img src="docs/screens/05-race-midway.png" width="200" alt="Replay race halfway through, the bot leading">
  <img src="docs/screens/06-result.png" width="200" alt="Result screen: you win 20.1 to minus 31.1">
  <img src="docs/screens/12-widget-lock.png" width="200" alt="Home screen with the Dibs widget saying lock your lineup, versus GKJ">
</p>

**[Download the APK](https://github.com/patrickballard/dibs/releases/latest)** (Android, arm64). It talks to the live API and Solana devnet; install a Mobile Wallet Adapter wallet first (on an emulator: `npx solana-mobile@latest device install fakewallet`).

## How a match works

1. **Today's slate.** Every day the server scouts about 20 long-tail Solana memecoins from CoinGecko's onchain data: real liquidity, real volume, pools older than two days, no majors, stablecoins, wrapped assets or tokenised stocks, and no coins where ten wallets hold most of the supply.
2. **Draft.** You snake-draft five coins against a bot manager or a friend. Once a coin is claimed, it's theirs. Each coin has a scouting card: GeckoTerminal trust score, liquidity, holders, top-10 concentration, pool age, a 7-day chart and an "injury report" (mint or freeze authority still live, thin pool, whale-heavy, rookie).
3. **Lock.** Your wallet signs a devnet transaction whose memo holds a SHA-256 fingerprint of both lineups. Dibs pays the fee, so you never need SOL. After this, nobody can change a pick.
4. **The replay.** The draft is blind: the last 24 hours of prices are hidden until you lock. Then those real 24 hours replay as a 45-second race, and the result comes with a receipt showing every start and end price.

**Scoring:** each coin scores `100 × ln(end ÷ start)`, capped at ±70. Start and end prices are each the median of 15 one-minute closes from the coin's main pool, so a single wick can't decide a match. Highest total wins; ties go to the best single pick, then fewer losing picks.

**Opponents:** a friend via an invite link, or one of three clearly labelled bots for when nobody's around (Momentum Mo chases the week's biggest mover, Whale Wendy trusts deep liquidity, Dart Dan throws darts). In a friend challenge you take turns picking, each of you signs your own lock, and the match plays the moment both lineups are locked.

**The social loop:**
- **Challenge links** (`/j/<match>`) open the app straight into the draft, with an install link for anyone who doesn't have it yet.
- **Push notifications** when it's your pick, when your friend locks, and at full time.
- **Shareable results** (`/r/<match>`): "Share result" sends a link that unfurls in X, Telegram or iMessage with the score and both lineups, and ends with "Call dibs on today's slate".
- **A home-screen widget** that shows whose turn it is or the latest score, so the rivalry stays on your phone.

## How the CoinGecko API is used

All CoinGecko calls happen on the server (a Cloudflare Worker), so the API key never ships in the app. Every number in the app can be traced to one of these endpoints:

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/pools/megafilter` | Discovering candidate Solana pools with floors on liquidity, 24h volume, pool age and trade count |
| `GET /onchain/networks/solana/tokens/{address}/info` | Scouting cards and vetting: GT score, holders, top-10 concentration, mint and freeze authority |
| `GET /coins/markets` | The top 100 coins by market cap, excluded from the slate so it stays long-tail |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour` (4-hour candles) | The 7-day sparkline and change on each card |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` | The 24-hour replay: 5-minute candles for the race and 1-minute closes for the start and end medians that decide the score |

The app shows "Price data by CoinGecko" and "On-chain data provided by GeckoTerminal" wherever this data appears.

## How Solana Mobile is used

- **Mobile Wallet Adapter** (via `@wallet-ui/react-native-kit`) for connecting and signing. Tested with the Mobile Wallet Adapter Fake Wallet on an Android emulator.
- **Verified app identity.** Dibs identifies itself to the wallet as `https://dibs-api.widgetworks.workers.dev`, which serves a Digital Asset Links file for the release signing key and the app icon, so wallets can show that the request really comes from Dibs.
- **Sign in with Solana.** The server issues a single-use nonce, the wallet signs the SIWS message, and the server verifies the ed25519 signature before issuing a session.
- **Signed lineup locks on devnet.** The server builds a memo transaction (`dibs:v1:<match>:<sha256 of both lineups>`) with its own devnet account as fee payer and signs it first. The player's wallet co-signs with `signTransactions`, and the app sends it to devnet. The server then checks offline that the message matches what it built byte for byte and that both signatures are valid, so a lineup can't be swapped after the fact.
- **Home-screen widget and push notifications** (Android): the widget shows your most urgent match (your turn, your lock, or the latest result), and friend matches send "you're on the clock" and "full time" notifications.

## Run it yourself

**API** (Cloudflare Worker + D1):

```bash
cd worker
npm install
cp .dev.vars.example .dev.vars   # add your CoinGecko key, a session secret and a devnet fee-payer key
npm run db:local
npm run dev                      # http://127.0.0.1:8787
```

Fund the fee-payer address with devnet SOL at [faucet.solana.com](https://faucet.solana.com). Push notifications are optional: they need a Firebase service account in `.dev.vars` and `google-services.json` in `app/`.

**App** (Expo development build, Android):

```bash
cd app
npm install
cp .env.example .env             # leave EXPO_PUBLIC_API_URL empty to use the local API
npx expo run:android
```

Mobile Wallet Adapter needs a development build, not Expo Go. On an emulator, install a wallet first (`npx solana-mobile@latest device install fakewallet`) and run `adb reverse tcp:8787 tcp:8787`.

**Tests:** `npm test` in `worker/` covers scoring, the draft, slate filtering, sign-in, lock verification and push. `npm run e2e:friends` plays a full friend challenge between two throwaway test wallets against the local API.

## Honest notes

- Everything onchain is on **devnet**. There is no money in Dibs: no entry fees, no prizes, no tokens.
- Bots are always labelled as bots. In testing, the friend in a friend challenge was a script with a test wallet (`worker/scripts/friend-bot.ts`), not a real person.
- Tested on an Android emulator with the Fake Wallet, not yet on a physical Seeker.
- Privacy policy: [dibs-api.widgetworks.workers.dev/privacy](https://dibs-api.widgetworks.workers.dev/privacy).

## Licence

Apache 2.0, as in [app/LICENSE](app/LICENSE) (the app started from Solana Mobile's `expo-kit-wallet` template). Fonts: Archivo and Atkinson Hyperlegible Mono under the SIL Open Font License.
