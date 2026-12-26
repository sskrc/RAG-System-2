import { useMemo, type ReactNode } from 'react';
import { ChatHostJobListContext } from '../../chat/chatHost';
import { useUserJobs } from '../../contexts/UserJobsContext';
import { chatJobOf } from './chatJobs';

/**
 * The app's jobs as the chat reads how far they got. A component of its own: a job that goes on draws this one
 * and what reads the list, not the page that holds the chat.
 */
const RagJobList = ({ children }: { children: ReactNode }) => {
    const { jobs } = useUserJobs();
    const list = useMemo(() => jobs.map(chatJobOf), [jobs]);
    return <ChatHostJobListContext.Provider value={list}>{children}</ChatHostJobListContext.Provider>;
};

export default RagJobList;
