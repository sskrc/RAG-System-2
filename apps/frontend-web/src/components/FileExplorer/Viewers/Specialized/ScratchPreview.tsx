import React from 'react';

interface ScratchPreviewProps {
    fileUuid: string;
    filename: string;
}

const ScratchPreview: React.FC<ScratchPreviewProps> = ({ fileUuid, filename }) => {
    const projectUrl = `${window.location.origin}/api/fs/files/${fileUuid}`;
    // Using TurboWarp embed with the project_url parameter
    const embedUrl = `https://turbowarp.org/embed.html?project_url=${encodeURIComponent(projectUrl)}`;

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#000' }}>
            <div style={{ flex: 1, position: 'relative' }}>
                <iframe
                    title={`Scratch Project: ${filename}`}
                    src={embedUrl}
                    style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: '100%',
                        border: 'none'
                    }}
                    allow="autoplay; fullscreen; camera; microphone"
                    allowFullScreen
                />
            </div>
            <div style={{ padding: '8px 16px', background: '#111', color: '#888', fontSize: '12px', textAlign: 'center' }}>
                Powered by TurboWarp
            </div>
        </div>
    );
};

export default ScratchPreview;
