# WordPlay

Homemade word games for family and friends. Everyone plays from their own phone's browser. Nobody needs an account or an app. Each group has its own leaderboard and dictionary.

## Not a commercial project

This is a toy for friends and family. It is not sold, carries no ads and is not affiliated with or endorsed by any game company or publisher. The code is licensed for noncommercial use only (see `LICENSE`). The word lists keep their own terms (see `public/words/SCOWL-notice.txt`).

## Games

- **Word Cubes:** everyone races on the same grid of letter cubes.
- **Five Letters:** one five-letter word a day for each group, six guesses each. Guesses use the group dictionary.
- **Honeycomb:** one seven-letter puzzle a day for each group, played at your own pace. A new one starts at midnight US Eastern time.

Honeycomb and Five Letters also have timed rounds that anyone can start at any time, with fresh letters or a fresh word for everyone.

A new game is listed in `public/core/games.js` and reports each player's wins, points, rounds and badges for the leaderboard.

## Run it on Cloudflare (recommended)

You need a free Cloudflare account and Node 22.19 or later. In this folder:

    npm install
    npx wrangler login
    npm run deploy

It prints the address. Run `npm run deploy` again to update; saved groups are kept. `npm run dev` runs it on your own computer.

## Or run it on the Synology NAS

You need DSM 7.2 or later with the Container Manager package installed.

1. In File Station, copy this whole folder to `docker/wordplay`. Keep the `data` folder: the game saves there, and Container Manager will not create it for you.
2. In Container Manager, open **Project**, then **Create**. Name it `wordplay`, set the path to `docker/wordplay`, and use the `compose.yaml` it finds there. Skip the web portal step and finish. The first build takes a few minutes.
3. On a phone on the home Wi-Fi, open `http://<NAS address>:8090`.

If port 8090 is taken, change the first number in `compose.yaml`.

## Let someone away from home join

The NAS needs an https address that works from outside.

1. **Control Panel > External Access > DDNS > Add**: choose Synology, pick a hostname, and tick the Let's Encrypt certificate.
2. **Control Panel > Login Portal > Advanced > Reverse Proxy > Create**: source HTTPS, a hostname such as `wordplay.<yours>.synology.me`, port 443. Destination HTTP, `localhost`, port 8090.
3. In the same rule, open **Custom Header > Create > WebSocket**. Without this, the page loads but the game never connects.
4. On the router, forward port 443 to the NAS.

Forwarding a port makes the NAS reachable from the internet, so keep DSM updated and use two-factor sign-in on its accounts. To avoid that, run the same container on a cloud host instead. It must be one instance that stays the same for everyone, with a disk mounted at `/data`.

Use the https address at home too, so that everybody has one link.

## Where things are

- `public/core/`: board, dictionary, scoring, stats and room rules. No network code, so solo modes can use them as they are.
- `public/`: the page. `net.js` connects to a live room, or runs one in the page for practice.
- A group's 8-letter code is its key: anyone who has it can join and change its dictionary. Anyone who can open the site can start their own group. The NAS server also locks out an address for ten minutes after thirty wrong codes; on Cloudflare the 8 random letters are the protection.
- Adding a word needs a definition, checked in `public/core/words.js`.
- `worker/index.js`: the Cloudflare server, one Durable Object for each group. `wrangler.jsonc` configures it.
- `server.js`: the same server for the NAS or any Node host.
- `data/<CODE>.json`: one group's players, tallies and dictionary.
- Back up the whole `data` folder. To upgrade, replace everything except `data`, then rebuild the project.

Run `npm install`, then `npm test` or `npm start` to work on it (Node 22 or later).

## Crosspatch

A turn-based crossing-word game on its own 13 by 13 board, with its own bonus squares and tile values. Rules are in `public/core/tiles.js` and the screens in `public/quilt.js`. Games are saved with the group, and each player is only sent their own tiles. There are no notifications yet; "Send a reminder" shares a link.

## Word lists

Group games are judged by `words/wow24.txt`: [WOW24](https://wordgameplayers.org/wgpo-official-words/), the WGPO Official Words, built from the North American tournament list (NWL2023). Words of 2 or more letters are kept; only Crosspatch uses the two-letter ones. The publisher's file states no license, so it is used here for private, non-commercial play and is not served to browsers.

Practice against the computer covers every game. It runs in the browser, with the computer players in `public/bots.js` (Easy, Medium or Hard), and uses `public/words/full.txt`, the public-domain ENABLE list (words of 2 to 17 letters). `common.txt` holds everyday words, used for puzzles, answers, the "nobody found" list and the computer players: ENABLE words that are also in SCOWL's common tiers and in WOW24, with rude words taken out. See `SCOWL-notice.txt`.
