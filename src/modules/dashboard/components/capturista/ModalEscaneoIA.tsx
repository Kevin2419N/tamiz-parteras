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

const limpiarTextoOCR = (raw: string): string =>
    (raw || '')
        .replace(/\r/g, '\n')
        .replace(/[|_—=~•]/g, ' ')
        .replace(/[^\S\n]+/g, ' ')
        .trim();

const normalizarUnidadesClues = (rawList: any[]): UnidadCLUES[] =>
    (Array.isArray(rawList) ? rawList : []).map((item: any) => ({
        ...item,
        clues: String(item?.clues ?? item?.clave_clues ?? item?.clues_unidad ?? '').trim(),
        nombre: String(item?.nombre ?? item?.nombre_unidad ?? item?.unidad ?? '').trim(),
        jurisdiccion: String(item?.jurisdiccion ?? '02 Istmo').trim() || '02 Istmo',
        estado: String(item?.estado ?? 'Oaxaca').trim() || 'Oaxaca'
    }));

const extraerDatosTarjetaGuthrie = (
    textoCrudo: string,
    unidades: UnidadCLUES[]
): Partial<GuthrieFormData> => {
    const texto = limpiarTextoOCR(textoCrudo);
    const mayus = texto.toUpperCase();
    const lineas = texto
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.length > 1);

    const resultado: Partial<GuthrieFormData> = {};

    // 1. Jurisdicción y Estado si aparecen
    if (mayus.includes('02 ISTMO') || mayus.includes('ISTMO')) {
        resultado.jurisdiccion = '02 Istmo';
    }
    if (mayus.includes('OAXACA')) {
        resultado.estado = 'Oaxaca';
        resultado.estadoMadre = 'Oaxaca';
    }

    // 2. Buscar coincidencia con catálogo CLUES (por clave o por nombre/localidad)
    const cluesExacta = mayus.replace(/\s+/g, '').match(/[A-Z]{2,6}[0-9]{5,7}/);
    if (cluesExacta) {
        resultado.clues = cluesExacta[0];
        const matchUnidad = unidades.find(
            u => (u.clues || '').toUpperCase() === cluesExacta[0]
        );
        if (matchUnidad) {
            resultado.unidadMedica = `${matchUnidad.clues} ${matchUnidad.nombre}`.trim();
        }
    }

    if (!resultado.unidadMedica && (mayus.includes('SALINAS') || mayus.includes('MARQUES') || mayus.includes('MARQUÉS'))) {
        const porSalinas = unidades.find(u =>
            (u.nombre || '').toUpperCase().includes('SALINAS')
        );
        if (porSalinas) {
            resultado.clues = porSalinas.clues;
            resultado.unidadMedica = `${porSalinas.clues} ${porSalinas.nombre}`.trim();
        }
    }

    // 3. Localidad / Municipio frecuentes en la cédula
    if (mayus.includes('SALINAS') && (mayus.includes('MARQUES') || mayus.includes('MARQUÉS') || mayus.includes('MAYUS'))) {
        resultado.coloniaLocalidad = 'SALINAS DEL MARQUÉS';
    }
    if (mayus.includes('SALINA CRUZ')) {
        resultado.municipioMadre = 'SALINA CRUZ';
    } else if (mayus.includes('JUCHITAN') || mayus.includes('JUCHITÁN')) {
        resultado.municipioMadre = 'Juchitán de Zaragoza';
    }

    // 4. CURP (completa o fragmento con fecha + sexo + entidad)
    const curpCompleta = mayus.replace(/\s+/g, '').match(/[A-Z]{4}[0-9]{6}[HM][A-Z]{5}[A-Z0-9][0-9]/);
    const curpParcial = mayus.replace(/\s+/g, '').match(/[0-9]{6}[HM][A-Z]{3,6}[0-9]{0,2}/);
    if (curpCompleta) {
        resultado.curpMadre = curpCompleta[0];
    } else if (curpParcial) {
        resultado.curpMadre = curpParcial[0];
    }

    // 5. Folio (números de 6 a 9 dígitos)
    const folios = [...mayus.matchAll(/\b\d{6,9}\b/g)].map(m => m[0]);
    if (folios[0]) {
        resultado.folio = folios[0];
    }

    // 6. Teléfono (10 dígitos) y CP (5 dígitos)
    const compactaNums = mayus.replace(/[^0-9]/g, ' ');
    const tel10 = compactaNums.match(/\b\d{10}\b/);
    if (tel10) {
        resultado.telefonoCelular = tel10[0];
    }
    const cp5 = [...mayus.matchAll(/\b(70\d{3}|68\d{3}|\d{5})\b/g)]
        .map(m => m[0])
        .find(n => n !== tel10?.[0]);
    if (cp5) {
        resultado.codigoPostalMadre = cp5;
    }

    // 7. Hora (HH:MM) si aparece
    const horaMatch = texto.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (horaMatch) {
        resultado.horaNacimiento = `${horaMatch[1].padStart(2, '0')}:${horaMatch[2]}`;
    }

    // 8. Resumen legible en Observaciones para confirmar que el OCR sí leyó la imagen
    const lineasLimpias = lineas.filter(l => /[A-Za-z0-9]{3,}/.test(l)).slice(0, 8);
    if (lineasLimpias.length > 0) {
        resultado.observacionesMuestra = `OCR: ${lineasLimpias.join(' / ')}`;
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
                    const rawList = Array.isArray(cluesRes.data)
                        ? cluesRes.data
                        : (cluesRes.data?.data || []);
                    unidades = normalizarUnidadesClues(rawList);
                } catch {
                    unidades = [];
                }

                setScanProgress(35);
                setCurrentStep('Analizando imagen de la cédula Guthrie...');

                const worker = await createWorker('spa');

                setScanProgress(70);
                setCurrentStep('Extrayendo datos visibles de la tarjeta...');

                const ret = await worker.recognize(file);
                const textoDetectado = ret.data?.text || '';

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