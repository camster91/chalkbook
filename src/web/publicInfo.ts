import { useEffect, useState } from 'react';
import { api } from './api';

export interface PublicInfo {
  supportEmail: string | null;
  privacyContactEmail: string | null;
}

const NONE: PublicInfo = { supportEmail: null, privacyContactEmail: null };

// The support and privacy addresses set on the admin page (no sign-in needed). A failure just
// leaves them hidden.
export function usePublicInfo(): PublicInfo {
  const [info, setInfo] = useState<PublicInfo>(NONE);
  useEffect(() => {
    let gone = false;
    api<PublicInfo>('/api/public-info')
      .then((i) => !gone && setInfo(i))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  return info;
}
