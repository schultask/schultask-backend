export const DATA_EXPORT_QUEUE = 'data-export';
export const EXPORT_LINK_DAYS = 7;
export const PURGE_AFTER_DAYS = 30;
// Redis key behind an emailed export link (person or company).
export const exportLinkKey = (tokenHash: string) => `export:${tokenHash}`;
