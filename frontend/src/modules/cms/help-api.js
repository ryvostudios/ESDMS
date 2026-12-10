import { apiClient } from "../../core/api/client.js";
import { buildQuery } from "../../core/api/query.js";

const EDITOR = "/cms/help/editor";
export const helpApi = {
  published: (search) => apiClient.get(`/cms/help/articles${buildQuery({ search })}`),
  editor: (search) => apiClient.get(`${EDITOR}${buildQuery({ search })}`),
  history: (id) => apiClient.get(`${EDITOR}/${id}`),
  create: (content) => apiClient.post(EDITOR, content),
  save: (id, body) => apiClient.put(`${EDITOR}/${id}`, body),
};
