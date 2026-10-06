import { errorMessage, isApiError } from '../../../lib/api';

/**
 * What to tell the user when saving an ACL failed. An fs or Google Drive
 * backend takes the owner and ACL of every entry from its settings, and the
 * server refuses a change with 409 `backend_access_fixed`: that gets its own
 * explanation rather than "failed" (it was a bare 500). Otherwise the
 * server's words, or the generic message.
 */
export const aclSaveFailureMessage = (error: unknown, t: (key: string) => string): string => {
    if (isApiError(error) && error.status === 409 && error.code === 'backend_access_fixed') {
        return t('acl.errors.fixedBySettings');
    }
    return errorMessage(error, t('acl.errors.saveFailed'));
};
