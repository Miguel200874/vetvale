import { getHealthJson } from '../server/openrouter-shared.mjs';

export default function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).json(getHealthJson());
}
