import React, { useCallback, useEffect, useState, type RefObject } from 'react';
import styles from './SectionNav.module.css';

interface Section {
    element: HTMLElement;
    title: string;
}

interface SectionNavProps {
    /** What scrolls. */
    scrollRef: RefObject<HTMLElement | null>;
    /** Where the sections are: each `h3` in it is one. */
    contentRef: RefObject<HTMLElement | null>;
    label: string;
}

/** How far below the top edge a heading still counts as the one being read. */
const READING_LINE = 96;

/**
 * The contents of a long page, beside it. The list is read from the page's own
 * headings, because which sections there are depends on who is looking (an
 * administrator has twice as many) and on what the server answered.
 */
const SectionNav: React.FC<SectionNavProps> = ({ scrollRef, contentRef, label }) => {
    const [sections, setSections] = useState<Section[]>([]);
    const [current, setCurrent] = useState(0);

    useEffect(() => {
        const content = contentRef.current;
        if (!content) return;
        const collect = () => {
            const found = Array.from(content.querySelectorAll('h3'), (element) => ({
                element: element as HTMLElement,
                title: element.textContent?.trim() ?? '',
            }));
            setSections((held) => (
                held.length === found.length && held.every((section, i) => section.element === found[i].element && section.title === found[i].title)
                    ? held : found
            ));
        };
        collect();
        const observer = new MutationObserver(collect);
        observer.observe(content, { childList: true, subtree: true, characterData: true });
        return () => observer.disconnect();
    }, [contentRef]);

    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller || sections.length === 0) return;
        const follow = () => {
            const atEnd = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
            const line = scroller.getBoundingClientRect().top + READING_LINE;
            const passed = sections.filter(({ element }) => element.getBoundingClientRect().top <= line).length;
            setCurrent(atEnd ? sections.length - 1 : Math.max(0, passed - 1));
        };
        follow();
        scroller.addEventListener('scroll', follow, { passive: true });
        return () => scroller.removeEventListener('scroll', follow);
    }, [scrollRef, sections]);

    const go = useCallback((element: HTMLElement) => {
        element.scrollIntoView({ block: 'start' });
    }, []);

    return (
        <nav className={styles.nav} aria-label={label}>
            {sections.map(({ element, title }, index) => (
                <button
                    key={`${index}-${title}`}
                    type="button"
                    aria-current={index === current ? 'true' : undefined}
                    className={`ui-hover-soft ${styles.item} ${index === current ? styles.itemCurrent : ''}`}
                    onClick={() => go(element)}
                >
                    {title}
                </button>
            ))}
        </nav>
    );
};

export default SectionNav;
