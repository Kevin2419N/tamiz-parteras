/* spell-checker: disable */
import React, { useState } from 'react';
import { Camera, Upload, Sparkles, X, RefreshCw, FileText, Cpu } from 'lucide-react';
import type { GuthrieFormData, UnidadCLUES } from './types';
import { createWorker } from 'tesseract.js';
import { http } from '../../../../services/http';

interface ModalEscaneoIAProps {
    isOpen: boolean;
    onClose: () => void;
    onScanComplete: (scannedData: Partial<GuthrieFormData>) => void;
}

const normalizarTextoOCR = (raw: string): string =>
    raw
        .replace(/\r/g, '\n')
        .replace(/[|]/g, 'I')
        .replace(/[ \t]+/g, ' ')
        .trim();

const extraerDatosTarjetaGuthrie = (
    textoCrudo: string,
    unidades: UnidadCLUES[]
): Partial<GuthrieFormData> => {
    const texto = normalizarTextoOCR(textoCrudo);
    const textoMayus = texto.toUpperCase();
    const lineas = texto
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);

    // 1. CURP (18 caracteres)
    const curpMatch = textoMayus.match(/\b[A-Z]{4}[0-9]{6}[HM][A-Z]{5}[A-Z0-9][0-9]\b/);
    const curpMadre = curpMatch ? curpMatch[0] : '';

    // 2. Clave CLUES (ej. OCIMB007222 o 10-12 caracteres alfanuméricos con letras y números)
    const cluesMatch = textoMayus.match(/\b[A-Z]{2,6}[0-9]{5,7}\b/);
    const cluesDetectada = cluesMatch ? cluesMatch[0] : '';

    const unidadEnCatalogo = cluesDetectada
        ? unidades.find(u => u.clues.toUpperCase() === cluesDetectada)
        : undefined;

    // 3. Folio (evitar confundir con CP, teléfono o año; busca 6 a 9 dígitos)
    const candidatosFolio = [...textoMayus.matchAll(/\b\d{6,9}\b/g)]
        .map(m => m[0])
        .filter(num => num !== curpMadre);
    const folio = candidatosFolio[0] || '';

    // 4. Teléfono (10 dígitos, priorizando lada regional 971 o cualquier 10 dígitos no igual al folio)
    const telefonos = [...textoMayus.matchAll(/\b\d{10}\b/g)]
        .map(m => m[0])
        .filter(t => t !== folio);
    const telefonoCelular =
        telefonos.find(t => t.startsWith('971')) || telefonos[0] || '';

    // 5. Código Postal (5 dígitos que no sean parte de teléfono/folio)
    const cps = [...textoMayus.matchAll(/\b\d{5}\b/g)]
        .map(m => m[0])
        .filter(cp => !folio.includes(cp) && !telefonoCelular.includes(cp));
    const codigoPostalMadre = cps[0] || '';

    // 6. Peso (g) y Talla (cm) si aparecen etiquetados
    const pesoMatch = textoMayus.match(/(?:PESO|G|GRS?)[:\s.-]*(\d{3,4})\s*(?:G|GRS?)?\b/);
    const tallaMatch = textoMayus.match(/(?:TALLA|CM)[:\s.-]*(\d{2}(?:\.\d)?)\s*(?:CM)?\b/);

    // 7. Fechas (DD/MM/YYYY o YYYY-MM-DD) y Horas (HH:MM)
    const fechasMatch = [...texto.matchAll(/\b(\d{2}[/-]\d{2}[/-]\d{4}|\d{4}-\d{2}-\d{2})\b/g)].map(m => m[1]);
    const horasMatch = [...texto.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)].map(m =>
        `${m[1].padStart(2, '0')}:${m[2]}`
    );

    const convertirFechaISO = (rawFecha?: string): string | undefined => {
        if (!rawFecha) return undefined;
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawFecha)) return rawFecha;
        const partes = rawFecha.split(/[/-]/);
        if (partes.length === 3) {
            const [d, m, y] = partes;
            return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
        }
        return undefined;
    };

    // 8. Observaciones: guardar líneas útiles si no están vacías
    const observacionesMuestra = lineas.slice(0, 6).join(' | ');

    const resultado: Partial<GuthrieFormData> = {};

    if (folio) resultado.folio = folio;
    if (cluesDetectada) resultado.clues = cluesDetectada;
    if (unidadEnCatalogo) {
        resultado.unidadMedica = `${unidadEnCatalogo.clues} ${unidadEnCatalogo.nombre}`.trim();
        resultado.jurisdiccion = unidadEnCatalogo.jurisdiccion || '02 Istmo';
        resultado.estado = unidadEnCatalogo.estado || 'Oaxaca';
    } else if (cluesDetectada) {
        resultado.unidadMedica = cluesDetectada;
    }

    if (curpMadre) resultado.curpMadre = curpMadre;
    if (telefonoCelular) resultado.telefonoCelular = telefonoCelular;
    if (codigoPostalMadre) resultado.codigoPostalMadre = codigoPostalMadre;
    if (pesoMatch?.[1]) resultado.pesoGramos = pesoMatch[1];
    if (tallaMatch?.[1]) resultado.tallaCm = tallaMatch[1];

    const fechaNacISO = convertirFechaISO(fechasMatch[0]);
    const fechaTomaISO = convertirFechaISO(fechasMatch[1]);
    if (fechaNacISO) resultado.fechaNacimiento = fechaNacISO;
    if (fechaTomaISO) resultado.fechaToma = fechaTomaISO;
    if (horasMatch[0]) resultado.horaNacimiento = horasMatch[0];
    if (horasMatch[1]) resultado.horaToma = horasMatch[1];

    if (observacionesMuestra) {
        resultado.observacionesMuestra = `OCR detectado: ${observacionesMuestra}`;
    }

    return resultado;
};

export const ModalEscaneoIA: React.FC<ModalEscaneoIAProps> = ({ isOpen, onClose, onScanComplete }) => {
    const [isScanning, setIsScanning] = useState(false);
    const [scanProgress, setScanProgress] = useState(0);
    const [currentStep, setCurrentStep] = useState('');
    const [selectedImage, setSelectedImage] = useState<string | null>(null);

    if (!isOpen) return null;

    const processImageScan = async (imgSrc: string, file?: File) => {
        setSelectedImage(imgSrc);
        setIsScanning(true);
        setScanProgress(15);
        setCurrentStep('Inicializando motor OCR local y catálogo CLUES...');

        try {
            if (file) {
                let unidades: UnidadCLUES[] = [];
                try {
                    const cluesRes = await http.get('/clues');
                    unidades = Array.isArray(cluesRes.data)
                        ? cluesRes.data
                        : (cluesRes.data?.data || []);
                } catch {
                    unidades = [];
                }

                setScanProgress(35);
                setCurrentStep('Analizando imagen de la cédula Guthrie...');

                const worker = await createWorker('spa');

                setScanProgress(70);
                setCurrentStep('Extrayendo folio, CURP, CLUES y datos visibles...');

                const ret = await worker.recognize(file);
                const textoDetectado = ret.data.text || '';

                console.log('=== TEXTO CRUDO DETECTADO POR OCR ===');
                console.log(textoDetectado);
                console.log('====================================');

                await worker.terminate();

                setScanProgress(90);
                setCurrentStep('Interpretando campos detectados...');

                const scannedData = extraerDatosTarjetaGuthrie(textoDetectado, unidades);

                setScanProgress(100);
                setCurrentStep('¡Lectura OCR completada!');

                setTimeout(() => {
                    setIsScanning(false);
                    onScanComplete(scannedData);
                    onClose();
                }, 500);
            }
        } catch (error) {
            console.error('Error al procesar OCR local:', error);
            setIsScanning(false);
            alert('Ocurrió un error al leer la imagen de la tarjeta con el escáner local.');
        }
    };

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            const reader = new FileReader();
            reader.onload = (event) => {
                const img = event.target?.result as string;
                processImageScan(img, file);
            };
            reader.readAsDataURL(file);
        }
    };

    return (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-2xl z-50 flex items-center justify-center p-4 animate-fadeIn">

            <style>{`
                @keyframes scanLaser {
                    0% { top: 0%; opacity: 0.8; }
                    50% { opacity: 1; }
                    100% { top: 100%; opacity: 0.8; }
                }
                .laser-beam {
                    animation: scanLaser 2s ease-in-out infinite alternate;
                }
            `}</style>

            <div className="relative border border-white/30 bg-white/10 max-w-xl w-full p-6 sm:p-8 rounded-3xl shadow-[0_25px_60px_-15px_rgba(0,0,0,0.8)] backdrop-blur-3xl space-y-6 text-white overflow-hidden">

                <div className="absolute -top-24 -left-24 size-48 rounded-full bg-cyan-500/20 blur-3xl pointer-events-none" />
                <div className="absolute -bottom-24 -right-24 size-48 rounded-full bg-blue-500/20 blur-3xl pointer-events-none" />

                <div className="relative z-10 flex items-center justify-between border-b border-white/20 pb-4">
                    <div className="flex items-center gap-3.5">
                        <div className="p-3 bg-cyan-500/20 text-cyan-300 rounded-2xl shadow-lg border border-cyan-400/40 backdrop-blur-md">
                            <Sparkles className="w-5 h-5 animate-pulse" />
                        </div>
                        <div>
                            <span className="text-[9px] font-black uppercase text-cyan-200 tracking-widest block">
                                Servicios de Salud de Oaxaca • Escaneo Inteligente OCR
                            </span>
                            <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
                                Captura Automática por IA (Tarjeta Guthrie)
                            </h2>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2.5 text-white/70 hover:text-white bg-white/5 hover:bg-white/15 rounded-2xl transition-all cursor-pointer border border-white/20 backdrop-blur-md"
                        disabled={isScanning}
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {isScanning ? (
                    <div className="relative z-10 py-4 space-y-6 text-center">
                        <div className="relative w-full max-w-sm mx-auto h-64 rounded-2xl overflow-hidden border-2 border-cyan-400/50 shadow-2xl bg-slate-950/80 flex items-center justify-center">
                            {selectedImage && (
                                <img
                                    src={selectedImage}
                                    alt="Tarjeta Guthrie"
                                    className="w-full h-full object-cover opacity-85 filter contrast-125"
                                />
                            )}

                            <div className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_20px_#22d3ee] laser-beam z-20" />
                            <div className="absolute inset-0 bg-cyan-500/5 pointer-events-none" />

                            <div className="absolute top-3 right-3 bg-slate-950/80 backdrop-blur-md px-3 py-1.5 rounded-full text-cyan-300 text-[10px] font-mono font-extrabold flex items-center gap-2 border border-cyan-400/40 shadow-lg">
                                <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                                <span>PROCESANDO OCR LOCAL...</span>
                            </div>
                        </div>

                        <div className="space-y-2.5 max-w-sm mx-auto">
                            <div className="flex justify-between text-xs font-bold text-cyan-100">
                                <span className="flex items-center gap-1.5 truncate">
                                    <Cpu className="w-3.5 h-3.5 text-cyan-400 shrink-0 animate-pulse" />
                                    <span>{currentStep}</span>
                                </span>
                                <span className="text-cyan-300 font-mono font-black">{scanProgress}%</span>
                            </div>
                            <div className="w-full bg-white/5 rounded-full h-3 border border-white/20 overflow-hidden p-0.5 backdrop-blur-md">
                                <div
                                    className="bg-gradient-to-r from-cyan-400 to-blue-600 h-full rounded-full transition-all duration-500 shadow-[0_0_15px_rgba(34,211,238,0.6)]"
                                    style={{ width: `${scanProgress}%` }}
                                />
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="relative z-10 space-y-6">
                        <div className="border-2 border-dashed border-white/30 bg-white/5 rounded-3xl p-8 text-center space-y-4 hover:border-cyan-400 hover:bg-white/10 transition-all backdrop-blur-md shadow-inner">
                            <div className="w-16 h-16 bg-cyan-500/20 text-cyan-300 rounded-2xl flex items-center justify-center mx-auto border border-cyan-400/30 shadow-lg shadow-cyan-950/50">
                                <Camera className="w-8 h-8" />
                            </div>
                            <div className="space-y-1">
                                <h3 className="text-base font-black text-white tracking-tight">
                                    Tome una foto o seleccione la imagen de la tarjeta Guthrie
                                </h3>
                                <p className="text-xs text-cyan-100/80 font-medium">
                                    El sistema leerá los datos visibles en la tarjeta en tiempo real sin rellenar información de otras muestras.
                                </p>
                            </div>

                            <label className="inline-flex items-center gap-2.5 px-6 py-3.5 bg-gradient-to-r from-cyan-400 to-blue-600 hover:brightness-110 text-white font-extrabold text-xs rounded-2xl shadow-lg shadow-cyan-950/50 cursor-pointer transition-all active:scale-95 border border-white/40">
                                <Upload className="w-4 h-4 text-cyan-100" />
                                <span>Seleccionar Archivo de Foto / Tarjeta</span>
                                <input
                                    type="file"
                                    accept="image/*"
                                    onChange={handleFileUpload}
                                    className="hidden"
                                />
                            </label>
                        </div>

                        <div className="p-4 bg-white/5 border border-white/20 rounded-2xl flex items-center gap-3 text-xs text-cyan-100/90 backdrop-blur-md">
                            <FileText className="w-4 h-4 text-cyan-300 shrink-0" />
                            <span>
                                Consejo: toma la foto con buena iluminación, de frente y sin reflejos; el texto detectado queda visible en consola para depurar etiquetas exactas de tu cédula.
                            </span>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default ModalEscaneoIA;