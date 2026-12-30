// What the connect form reads from a pasted address of Infisical, and what it opens (client/infisical-address.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { infisicalPage, openInfisical, projectAddress } from "../client/infisical-address";
import { infisicalUrlProblem } from "../shared/settings";

const ORG = "0b8e6a52-3c1d-4f70-9a5e-7d2c4b6f8a10";
const PROJECT = "2f9c41d0-1b7e-4c3a-8d5f-6e7a8b9c0d1e";
const PATH = `/projects/agent-vault/${PROJECT}`;

test("B299: a pasted address of an Agent Vault project gives its Infisical and its project ID, with or without the organization, whatever page, query or fragment follows", () => {
  for (const host of [
    "https://app.infisical.com",
    "https://eu.infisical.com",
    "https://vault.example.com:8443",
    "http://localhost:8080",
  ])
    for (const path of [PATH, `/organizations/${ORG}${PATH}`])
      for (const rest of ["", "/", "/settings", "/proxies?tab=a#b", "?x=1"])
        assert.deepEqual(projectAddress(`  ${host}${path}${rest}\n`), { infisicalUrl: host, projectId: PROJECT });
});

test("B299: any other text stays as typed: another product's project, plain http elsewhere, a user name in it, an ID half typed, a path before the project, no address", () => {
  const host = "https://app.infisical.com";
  for (const text of [
    "",
    PROJECT,
    host,
    `${host}/projects/secret-management/${PROJECT}/overview`,
    `http://vault.example.com${PATH}`,
    `https://someone@app.infisical.com${PATH}`,
    `https://:word@app.infisical.com${PATH}`,
    `${host}${PATH.slice(0, -1)}`,
    `${host}${PATH}0`,
    `${host}/sub${PATH}`,
    `${host}/organizations/acme${PATH}`,
    `app.infisical.com${PATH}`,
    `ftp://app.infisical.com${PATH}`,
    `${host}${PATH}/${"x".repeat(2048)}`,
  ])
    assert.equal(projectAddress(text), null, text);
});

test("B299: Infisical opens only at an address the settings would take, and at none that leads each device to itself", () => {
  const opened: string[] = [];
  const open = (url: string) => opened.push(url);
  for (const typed of [
    "",
    "app.infisical.com",
    "http://vault.example.com",
    "javascript:alert(1)",
    "https://someone@app.infisical.com",
    "http://localhost:8080",
    "https://127.0.0.1",
  ]) {
    assert.equal(infisicalPage(typed), null, typed);
    assert.equal(openInfisical(typed, open), null, typed);
  }
  for (const typed of ["https://app.infisical.com", " https://vault.example.com:8443/base "]) {
    assert.equal(infisicalUrlProblem(typed.trim()), null);
    openInfisical(typed, open);
  }
  assert.deepEqual(opened, ["https://app.infisical.com", "https://vault.example.com:8443/base"]);
});
