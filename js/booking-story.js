/*
 * js/booking-story.js — inviting someone to a booking (js/reserva.js): the
 * WhatsApp message, and a picture the size of an Instagram story. Neither one
 * carries the booking's code, the price or the customer's name.
 */

const SITE = 'https://inerciahn.com/reservas';

export function inviteText({ when, hours }) {
    return `Voy a correr en Simuladores Inercia el ${when}, de ${hours.replace(/\.$/, '')}. ¿Venís? Reservá tu simulador: ${SITE}`;
}

export const inviteUrl = (invite) => `https://api.whatsapp.com/send?text=${encodeURIComponent(inviteText(invite))}`;

function image(src) {
    return new Promise((resolve, reject) => {
        const node = document.createElement('img');
        node.onload = () => resolve(node);
        node.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
        node.src = src;
    });
}

/* lines: the day and hour, one per line. Gives the picture as a file. */
export async function drawStory(canvas, { lines, hours, photo }) {
    const [room, logo] = await Promise.all([image(photo), image('/media/logo.webp'), document.fonts.load('400 100px "Kenyan Coffee"'), document.fonts.load('500 40px Archivo')]);
    const [width, height] = [canvas.width, canvas.height] = [1080, 1920];
    const draw = canvas.getContext('2d');
    draw.fillStyle = '#000';
    draw.fillRect(0, 0, width, height);

    // The lines on the wall.
    draw.strokeStyle = '#3a1a00';
    draw.lineWidth = 16;
    for (const [x, bend] of [[90, -60], [270, -60], [450, -60], [630, 60], [810, 60], [990, 60]]) {
        draw.beginPath();
        draw.moveTo(x, 0);
        for (const [at, y] of [[x, 1000], [x + bend, 1230], [x + bend, 1560], [x, 1790], [x, height]]) draw.lineTo(at, y);
        draw.stroke();
    }

    // The photo, filling the top.
    const top = 940;
    const scale = Math.max(width / room.naturalWidth, top / room.naturalHeight);
    const [w, h] = [width / scale, top / scale];
    draw.drawImage(room, (room.naturalWidth - w) * 0.62, (room.naturalHeight - h) / 2, w, h, 0, 0, width, top);

    draw.textBaseline = 'alphabetic';
    draw.fillStyle = '#fff';
    draw.font = '400 170px "Kenyan Coffee"';
    lines.forEach((line, index) => draw.fillText(line, 80, 1140 + index * 162));
    draw.fillStyle = '#ff8b00';
    draw.font = '400 92px "Kenyan Coffee"';
    draw.fillText(hours, 80, 1140 + lines.length * 162);

    draw.drawImage(logo, 74, 1720, 420, 420 * (logo.naturalHeight / logo.naturalWidth));
    draw.fillStyle = '#fff';
    draw.font = '500 40px Archivo, sans-serif';
    draw.textAlign = 'right';
    draw.fillText('inerciahn.com', width - 80, 1802);
    draw.textAlign = 'left';

    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.92); });
    if (!blob) throw new Error('No se pudo crear la imagen');
    return new window.File([blob], 'simuladores-inercia.jpg', { type: 'image/jpeg' });
}

/* The phone's own share sheet, or a download. Says which one it was. */
export async function shareStory(file) {
    if (navigator.canShare?.({ files: [file] }) && window.matchMedia('(pointer: coarse)').matches) {
        try {
            await navigator.share({ files: [file] });
            return 'shared';
        } catch (error) {
            if (error.name === 'AbortError') return 'closed';
        }
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return 'saved';
}
