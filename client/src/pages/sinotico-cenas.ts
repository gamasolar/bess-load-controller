/**
 * Cenas do sinótico: uma imagem única por planta, em camadas.
 *
 * ARQUIVO GERADO a partir das imagens renderizadas e das medidas do protótipo.
 * Coordenadas de linhas, luzes e áreas de toque em pixels da imagem (1600 × 1600).
 * Etiquetas e pinos em pixels da cena do celular (390 × 408).
 *
 * Camadas, de baixo para cima: base (cena sem água), linhas no piso, recorte dos
 * equipamentos (cobre as linhas onde elas passam por trás) e a água da bomba.
 */
export type Grupo = "sol" | "inv" | "bat" | "bomba" | "rede" | "ctrl";
export type Cena = {
  base: string;
  recorte: string;
  agua: string;
  /** Onde a água entra na imagem: x, y, largura, altura. */
  aguaBox: number[];
  /** Contorno do piso, para a luz não vazar para fora dele (clip-path em %). */
  laje: string;
  linhas: Record<"sol" | "inv" | "bat" | "bomba" | "rede" | "dados", string[]>;
  /** Cabos aéreos até os poços, para quando a rede aérea tiver leitura. */
  cabos: string[];
  /** Luz no piso de cada equipamento: centro x, centro y, raio x, raio y. */
  luz: Record<Grupo, number[][]>;
  poca: number[];
  toque: Array<{ g: Grupo; x: number; y: number; w: number; h: number; nome?: "logger" | "poste"; z?: number }>;
  etiquetas: Record<"sol" | "inv" | "bat" | "bomba" | "rede", { left?: number; right?: number; top: number }>;
  pinos: { k1: number[]; contagem: number[]; campo: number[]; soc: number[][] };
};

/** Escala da imagem dentro da cena do celular e a folga acima dela. */
export const ESCALA = 390 / 1600;
export const FOLGA = 9;

export const CENAS: Record<"barragem" | "piscinao", Cena> = {
  "barragem": {
    "base": "/sinotico/barragem-base.webp",
    "recorte": "/sinotico/barragem-recorte.webp",
    "agua": "/sinotico/barragem-agua.webp",
    "aguaBox": [
      836,
      1135,
      237,
      325
    ],
    "laje": "1.31% 35.06%, 40.19% 12.50%, 98.69% 46.44%, 98.69% 70.12%, 96.19% 71.81%, 93.69% 73.25%, 91.19% 74.75%, 88.69% 76.19%, 86.19% 77.62%, 83.69% 79.12%, 81.19% 80.56%, 78.69% 82.00%, 76.19% 83.50%, 73.69% 84.94%, 71.19% 86.38%, 68.69% 87.81%, 66.19% 89.25%, 63.69% 90.69%, 61.19% 92.12%, 58.69% 93.56%, 56.19% 95.00%, 53.69% 96.44%, 51.19% 97.50%, 48.69% 97.50%, 46.19% 96.31%, 43.69% 94.88%, 41.19% 93.50%, 38.69% 92.06%, 36.19% 90.62%, 33.69% 89.19%, 31.19% 87.75%, 28.69% 86.25%, 26.19% 84.81%, 23.69% 83.38%, 21.19% 81.94%, 18.69% 80.44%, 16.19% 79.00%, 13.69% 77.56%, 11.19% 76.12%, 8.69% 74.62%, 6.19% 73.19%, 3.69% 71.75%, 1.31% 70.12%",
    "linhas": {
      "sol": [
        "M715 363.5L985 520"
      ],
      "inv": [
        "M1164 605.3L666.5 893.7Q644 906.8 666.5 919.8L739 961.8"
      ],
      "bat": [
        "M601.8 1027.6L431.2 1126.5Q408.7 1139.5 386.2 1126.5L256.2 1051.1"
      ],
      "bomba": [
        "M666.9 1065.3L491.1 1167.2Q468.6 1180.2 491.1 1193.3L548.6 1226.6"
      ],
      "rede": [
        "M900.3 939.4L1057.8 1030.7Q1080.3 1043.7 1102.8 1030.7L1175.1 988.8Q1197.6 975.7 1220.1 988.8L1415 1101.8"
      ],
      "dados": [
        "M294.2 1029.1L388.1 1083.5Q403.7 1092.5 419.2 1083.5L1210 625",
        "M884.5 813.7L1042 905"
      ]
    },
    "cabos": [
      "M1377 640L1364 698L1351 756L1334 815L1314 873L1288 931L1256 990L1216 1048L1166 1106",
      "M1446 640L1432 698L1418 756L1401 815L1381 873L1356 931L1325 990L1286 1048L1238 1106"
    ],
    "luz": {
      "sol": [
        [
          490,
          470,
          380,
          215
        ]
      ],
      "inv": [
        [
          1098,
          575,
          170,
          96
        ]
      ],
      "ctrl": [
        [
          760,
          985,
          250,
          142
        ]
      ],
      "bat": [
        [
          225,
          1028,
          165,
          94
        ]
      ],
      "bomba": [
        [
          650,
          1330,
          255,
          145
        ]
      ],
      "rede": [
        [
          1163,
          1300,
          150,
          86
        ],
        [
          1455,
          1125,
          95,
          54
        ]
      ]
    },
    "poca": [
      954,
      1386
    ],
    "toque": [
      {
        "g": "sol",
        "x": 90,
        "y": 45,
        "w": 810,
        "h": 520
      },
      {
        "g": "inv",
        "x": 965,
        "y": 240,
        "w": 265,
        "h": 410
      },
      {
        "g": "ctrl",
        "x": 580,
        "y": 520,
        "w": 360,
        "h": 560
      },
      {
        "g": "ctrl",
        "x": 965,
        "y": 720,
        "w": 140,
        "h": 220,
        "nome": "logger"
      },
      {
        "g": "bat",
        "x": 112,
        "y": 625,
        "w": 232,
        "h": 470
      },
      {
        "g": "bomba",
        "x": 465,
        "y": 1045,
        "w": 500,
        "h": 400,
        "z": 510
      },
      {
        "g": "rede",
        "x": 1050,
        "y": 1105,
        "w": 225,
        "h": 245
      },
      {
        "g": "rede",
        "x": 1350,
        "y": 500,
        "w": 215,
        "h": 680,
        "nome": "poste"
      }
    ],
    "etiquetas": {
      "sol": {
        "left": 4,
        "top": 4
      },
      "inv": {
        "right": 4,
        "top": 30
      },
      "bat": {
        "left": 4,
        "top": 290
      },
      "bomba": {
        "left": 100,
        "top": 364
      },
      "rede": {
        "right": 4,
        "top": 352
      }
    },
    "pinos": {
      "k1": [
        168,
        149
      ],
      "contagem": [
        128,
        331
      ],
      "campo": [
        116,
        331
      ],
      "soc": []
    }
  },
  "piscinao": {
    "base": "/sinotico/piscinao-base.webp",
    "recorte": "/sinotico/piscinao-recorte.webp",
    "agua": "/sinotico/piscinao-agua.webp",
    "aguaBox": [
      833,
      1135,
      244,
      327
    ],
    "laje": "1.38% 34.88%, 40.25% 12.31%, 98.56% 46.12%, 98.56% 70.00%, 96.06% 71.81%, 93.56% 73.25%, 91.06% 74.69%, 88.56% 76.12%, 86.06% 77.56%, 83.56% 79.00%, 81.06% 80.50%, 78.56% 81.94%, 76.06% 83.38%, 73.56% 84.81%, 71.06% 86.25%, 68.56% 87.62%, 66.06% 89.06%, 63.56% 90.50%, 61.06% 91.94%, 58.56% 93.38%, 56.06% 94.75%, 53.56% 96.19%, 51.06% 97.19%, 48.56% 97.19%, 46.06% 96.19%, 43.56% 94.75%, 41.06% 93.38%, 38.56% 91.94%, 36.06% 90.50%, 33.56% 89.06%, 31.06% 87.69%, 28.56% 86.25%, 26.06% 84.81%, 23.56% 83.31%, 21.06% 81.88%, 18.56% 80.44%, 16.06% 78.94%, 13.56% 77.50%, 11.06% 76.06%, 8.56% 74.62%, 6.06% 73.12%, 3.56% 71.62%, 1.38% 69.94%",
    "linhas": {
      "sol": [
        "M715 363.5L985 520"
      ],
      "inv": [
        "M1164 605.3L666.5 893.7Q644 906.8 666.5 919.8L739 961.8"
      ],
      "bat": [
        "M618.1 1037L433.9 1143.8Q411.4 1156.9 388.9 1143.8L354.8 1124",
        "M279.6 949.2L524.5 1091.3"
      ],
      "bomba": [
        "M666.9 1065.3L491.1 1167.2Q468.6 1180.2 491.1 1193.3L548.6 1226.6"
      ],
      "rede": [
        "M900.3 939.4L1057.8 1030.7Q1080.3 1043.7 1102.8 1030.7L1175.1 988.8Q1197.6 975.7 1220.1 988.8L1415 1101.8"
      ],
      "dados": [
        "M396.8 1099.7L395.4 1098.9Q394 1098.1 395.4 1097.3L1210 625",
        "M884.5 813.7L1042 905"
      ]
    },
    "cabos": [
      "M1371 640L1358 698L1338 756L1313 815L1283 873L1249 931L1213 990L1174 1048L1135 1106",
      "M1427 640L1413 698L1395 756L1372 815L1346 873L1317 931L1284 990L1249 1048L1212 1106",
      "M1433 640L1439 698L1435 756L1422 815L1403 873L1380 931L1355 990L1328 1048L1303 1106"
    ],
    "luz": {
      "sol": [
        [
          490,
          470,
          380,
          215
        ]
      ],
      "inv": [
        [
          1098,
          575,
          170,
          96
        ]
      ],
      "ctrl": [
        [
          760,
          985,
          250,
          142
        ]
      ],
      "bat": [
        [
          268,
          1045,
          265,
          150
        ]
      ],
      "bomba": [
        [
          650,
          1330,
          255,
          145
        ]
      ],
      "rede": [
        [
          1205,
          1272,
          195,
          108
        ],
        [
          1455,
          1125,
          95,
          54
        ]
      ]
    },
    "poca": [
      954,
      1386
    ],
    "toque": [
      {
        "g": "sol",
        "x": 90,
        "y": 45,
        "w": 810,
        "h": 520
      },
      {
        "g": "inv",
        "x": 965,
        "y": 240,
        "w": 265,
        "h": 410
      },
      {
        "g": "ctrl",
        "x": 580,
        "y": 520,
        "w": 360,
        "h": 560
      },
      {
        "g": "ctrl",
        "x": 965,
        "y": 720,
        "w": 140,
        "h": 220,
        "nome": "logger"
      },
      {
        "g": "bat",
        "x": 90,
        "y": 565,
        "w": 345,
        "h": 600
      },
      {
        "g": "bomba",
        "x": 465,
        "y": 1045,
        "w": 500,
        "h": 400,
        "z": 510
      },
      {
        "g": "rede",
        "x": 1050,
        "y": 1065,
        "w": 310,
        "h": 280
      },
      {
        "g": "rede",
        "x": 1350,
        "y": 500,
        "w": 215,
        "h": 680,
        "nome": "poste"
      }
    ],
    "etiquetas": {
      "sol": {
        "left": 4,
        "top": 4
      },
      "inv": {
        "right": 4,
        "top": 30
      },
      "bat": {
        "left": 4,
        "top": 300
      },
      "bomba": {
        "left": 100,
        "top": 364
      },
      "rede": {
        "right": 4,
        "top": 352
      }
    },
    "pinos": {
      "k1": [
        168,
        149
      ],
      "contagem": [
        128,
        331
      ],
      "campo": [
        116,
        331
      ],
      "soc": [
        [
          31,
          152
        ],
        [
          61,
          189
        ]
      ]
    }
  }
};
