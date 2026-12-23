import os
os.environ["USE_LIBUV"] = "0"
import ultralytics
from ultralytics import YOLO    

data_path = r"f:\CODING\vehicledetect\dataset\pingpong table tennis ball.v2-v3-mixed.yolov11\data.yaml"
#model = YOLO("yolo12l-seg.yaml")
#model = YOLO("yolo26x-seg.pt")
model = YOLO("yolo11n.pt")
#model = YOLO(r"model/yolov8x-seg.pt")
#add_wandb_callback(model, enable_model_checkpointing=True)
if __name__ == '__main__':
    results = model.train(data=data_path,   # tempat dataset
                          
                    epochs=200,       # Jumlah evolusi
                    time=None,        # Durasi pelatihan (none = unlimited)
                    patience=40,      # klo sampe segini gada improvement, STOP train
                    batch=8,          # Minimal 2 untuk dual GPU (1 per GPU; batch=4 OOM di VRAM 12GB saat imgsz=1280)
                    imgsz=640,       # Ukuran gambar untuk pelatihan (default adalah 640)
                      save=True,        
                      save_period=-1,   # Frekuensi penyimpanan model (default adalah -1)
                      cache=False,      # Jangan gunakan kecuali RAM 128GB
                      device=0,     # gpu yang dipake [0,1] = dual gpu
                      workers=0,        # Jumlah pararel program
                      project=r"f:\CODING\vehicledetect\runs\segment",  # tempat nyimpen hasil training
                      name=None,        # Nama folder
                      exist_ok=False,   # timpa folder yang udah ada?
                      pretrained=True,  # Menggunakan model sebelumnya misal yolo8s
                      
                      optimizer='auto',  # Ngatur learning rate, momentum, lrf, sama algoritma gradient descent, harus dipelajari (default adalah 'SGD', alternatif: 'Adam', 'AdamW')
                      
                      deterministic=True,  # jika semua parameter sama, hasilnya sama
                      single_cls=False,     # semua class dianggep jadi 1 class
                      classes=None,         #pilih class mana aja yang dipake [0,1,3]
                      rect=False,        # gambar input tanpa padding / black bar
                      multi_scale=False, # multi imgsz sesuai input
                      
                      cos_lr=False,      # Ngurangin learning rate pake skala cosine (normalnya ngikut optimizer)
                      close_mosaic=20,   # matikan mosaic augment pada N epoch terakhir
                      resume=False,      # cuma pake ini buat lanjut train, kodenya dibawah
                      amp = True,       # gabungin fp32 (super akurat) sama fp16 (cukup akurat), sedikit lebih cepet - akurat
                      fraction=1.0,      # berapa persen gambar dataset dipake
                      profile = False,  #cuma pake klo modelnya mau diubah ke format tensorRT
                      freeze = None,    #freeze N layer pertama, jadi cuma ngubah layer neuron yg bagian belakang
                      
                      lr0=0.0005,         # Learning rate awal (default adalah 0.01)
                      lrf=0.001,          # learning rate final = lr0 * lrf
                      momentum=0.9,   # Kayak hukum inersia (default adalah 0.937)
                      weight_decay=0.00056, # Kikis ukuran model agar gak kebesaran / terlalu kompleks (default adalah 0.0005)
                      warmup_epochs=7.0, # jumlah evolusi pemanasan, pas pemanasan dipake setting warmup,nggk pake setting utama (default adalah 3.0)
                      warmup_momentum=0.8, # Momentum pas epoch pemanasan (default adalah 0.8)
                      warmup_bias_lr=0.1, # Learning rate pas pemanasan (default adalah 0.1)

                      box=7.5,         # Skala fokus pada akurasi koordinat box (default adalah 7.5)
                      cls=0.5,          # Skala fokus pada akurasi class (default adalah 0.5)
                      dfl = 1.5,        # Skala fokus pada focal loss, tambahin ini klo misal objeknya sangat mirip (default adalah 1.5)
                      mask_ratio = 2,    # khusus segmentasi, datasetnya dipersimpel (default 4)
                      dropout=0.0,      # kayak nyabut sel neuronnya secara random (default adalah 0.0)
                      val = True,       # validasi (default adalah True)
                      plots = True,     # logging (default adalah True)
                      overlap_mask = True, #khusus segmentasi, true = let overlap, false = nms

                      #BAWAH INI ADALAH AUGMENTASI LAGI PAS TRAINING
                      hsv_h=0.0,      # HSV-Hue (default adalah 0.015)
                      hsv_s=0.7,        # HSV-Saturation (default adalah 0.7)
                      hsv_v=0.4,        # HSV-Value (default adalah 0.4)
                      degrees=20,      # rotasi gambar (default adalah 0.0)
                      translate=0.1,    # geser gambar (default adalah 0.1)
                      scale=0.5,        # Skala gambar (default adalah 0.5)
                      shear=0.0,        # miringin gambar (default adalah 0.0)
                      perspective=0.0,  # Perspektif gambar (default adalah 0.0)
                      flipud=0.5,       # Flip gambar atas-bawah (default adalah 0.0)
                      fliplr=0.5,       # Flip gambar kiri-kanan (default adalah 0.5)
                      mosaic=0.8,       # gabungin 4 gambar jadi 1 (default adalah 1.0)
                      mixup=0.0,        # nempel gambar tapi pake transparan (default adalah 0.0)
                      #copy_paste=0.0,   # Khsus segmentasi (default adalah 0.0)
                      #copy_paste_mode = 'flip', #'mixup' = 50% transparent
                      auto_augment = 'randaugment', #pilih augmentasinya diatas pake apa yang di apply ke gambarnya
                      #erasing=0.4,      # ONLY CLASSIFICATION (default adalah 0.4)
                      )

# wandb.finish()