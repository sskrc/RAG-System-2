import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../lib/api';
import { aclSaveFailureMessage } from '../aclSaveFailure';

const t = (key: string) => `[${key}]`;

describe('aclSaveFailureMessage', () => {
    it('explains a backend whose settings fix the owner and ACL', () => {
        const refused = new ApiError({
            kind: 'client',
            status: 409,
            code: 'backend_access_fixed',
            message: 'Request failed with status code 409',
            detail: "this backend's owner and ACL come from its settings (owner_uid, owner_gid, acl)",
        });
        expect(aclSaveFailureMessage(refused, t)).toBe('[acl.errors.fixedBySettings]');
    });

    it("shows the server's words for another refusal and the generic message otherwise", () => {
        const unknownUser = new ApiError({ kind: 'client', status: 400, message: 'x', detail: "User 'nobody' not found" });
        expect(aclSaveFailureMessage(unknownUser, t)).toBe("User 'nobody' not found");
        const otherConflict = new ApiError({ kind: 'client', status: 409, code: 'something_else', message: 'x' });
        expect(aclSaveFailureMessage(otherConflict, t)).toBe('[acl.errors.saveFailed]');
        expect(aclSaveFailureMessage(new ApiError({ kind: 'network', message: 'Network Error' }), t)).toBe('[acl.errors.saveFailed]');
    });
});
