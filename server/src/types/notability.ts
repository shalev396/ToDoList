/** A member's own Notability, read only: whether it is connected, and the notes a search finds. */
export interface NotabilityStatus {
  connected: boolean;
  /** It was connected, and Notability no longer accepts it: connect again. */
  expired: boolean;
}

export interface NotabilityNote {
  id: string;
  title: string;
  /** A line of what matched, or when it was changed, when Notability says. */
  detail: string | null;
}
