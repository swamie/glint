"use strict";
// Released copies install only a higher number, so the left side always goes up. Players see the right side.
const GLINT_VERSIONS = {
  "2.0.0": "2.0.0",
  "2.1.0": "2.0.1",
  "2.2.0": "2.0.2",
  "2.2.1": "2.0.3",
  "2.2.2": "2.0.4",
  "2.2.3": "2.0.5",
  "2.3.0": "2.0.6",
  "2.4.0": "2.0.7",
  "2.5.0": "2.0.8",
  "2.6.0": "2.0.9",
  "2.7.0": "2.0.10",
  "2.7.1": "2.1.0",
  "2.7.2": "2.1.1",
  "2.7.3": "2.1.2",
  "2.7.4": "2.1.3",
  "2.7.5": "2.1.4",
  "2.7.6": "2.1.5",
  "2.7.7": "2.1.6",
  "2.7.8": "2.1.7",
  "2.7.9": "2.1.8",
  "2.7.10": "2.1.9",
};

function verName(real) {
  const [, number, rest] = /^(\d+\.\d+\.\d+)?(.*)$/.exec(String(real ?? ""));
  return (GLINT_VERSIONS[number] || number || "") + rest;
}
