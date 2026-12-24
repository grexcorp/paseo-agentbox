/*
 * The plugin's version, as `package.json` names it. Paseo bundles only client/, server/ and shared/, so the code cannot
 * read `package.json`; a test holds the two the same, and a release raises both (CONTRIBUTING.md, "Releasing").
 */
export const PLUGIN_VERSION = "1.0.0-rc.2";

/** The plugin's repository, as the app links to it. */
export const REPO_URL = "https://github.com/grexcorp/paseo-agentbox";

/** Where the pages of the plugin's docs lie. */
export const DOCS_URL = `${REPO_URL}/blob/main/docs/`;
