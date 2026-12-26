export const MODES = Object.freeze(['loop', 'order', 'shuffle', 'single']);

function shuffled(total, random) {
    const list = Array.from({length: total}, (_, i) => i);
    for (let i = total - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
}

export function createPlayback(total, currentIndex = 0, mode = 'loop', random = Math.random) {
    if (!Number.isSafeInteger(total) || !validIndex(currentIndex, total) || !MODES.includes(mode)) {
        throw new RangeError('播放列表、序号或模式无效。');
    }
    const shuffle = mode === 'shuffle' ? {
        remaining: shuffled(total, random).filter(index => index !== currentIndex),
        history: [],
        forward: []
    } : null;
    return {total, currentIndex, mode, shuffle};
}

export function validIndex(index, total) {
    return Number.isInteger(index) && index >= 0 && index < total;
}

// 回退后的“下一首”沿真实时间线前进，不重复消耗本轮待播项。
function moveShuffle({total, currentIndex, shuffle}, action, target, random) {
    let {remaining, history, forward} = shuffle;
    if (action === 'PREVIOUS') {
        if (!history.length) return {effect: 'boundary'};
        return {
            effect: 'navigate', currentIndex: history.at(-1),
            shuffle: {remaining, history: history.slice(0, -1), forward: [...forward, currentIndex]}
        };
    }

    let next;
    if (action === 'JUMP') {
        next = target;
        remaining = remaining.filter(index => index !== target);
        forward = [];
    } else if (forward.length) {
        next = forward.at(-1);
        forward = forward.slice(0, -1);
    } else {
        if (!remaining.length) {
            remaining = shuffled(total, random);
            // 保留新一轮的全部项，同时避免跨轮连续两次播同一首。
            if (total > 1 && remaining.at(-1) === currentIndex) {
                const other = Math.floor(random() * (total - 1));
                [remaining[other], remaining[total - 1]] = [currentIndex, remaining[other]];
            }
        }
        next = remaining.at(-1);
        remaining = remaining.slice(0, -1);
    }
    return {
        effect: 'navigate', currentIndex: next,
        shuffle: {remaining, history: [...history, currentIndex].slice(-10000), forward}
    };
}

export function move(playback, action, target, random = Math.random) {
    const {currentIndex, total, mode} = playback;
    const ended = action === 'VIDEO_ENDED';
    if (!['NEXT', 'PREVIOUS', 'VIDEO_ENDED', 'JUMP'].includes(action) ||
        (action === 'JUMP' && !validIndex(target, total))) {
        throw new RangeError('切换操作或播放序号无效。');
    }
    if (ended && (mode === 'single' || (total === 1 && mode !== 'order'))) {
        return {effect: 'replay'};
    }
    if (mode === 'shuffle') return moveShuffle(playback, action, target, random);
    const next = action === 'JUMP' ? target : currentIndex + (action === 'PREVIOUS' ? -1 : 1);
    if (mode === 'order' && !validIndex(next, total)) {
        return {effect: ended ? 'complete' : 'boundary'};
    }
    return {effect: 'navigate', currentIndex: (next + total) % total, shuffle: null};
}
