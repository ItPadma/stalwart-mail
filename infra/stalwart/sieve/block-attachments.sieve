require ["mime", "foreverypart", "reject"];
foreverypart {
  if header :mime :param ["filename", "name"] :matches ["Content-Disposition", "Content-Type"]
     ["*.exe","*.bat","*.cmd","*.com","*.scr","*.pif","*.msi","*.js","*.jse","*.vbs","*.vbe","*.wsf","*.hta","*.ps1","*.lnk","*.jar","*.cpl","*.reg","*.iso","*.img","*.vhd","*.vhdx","*.ace","*.arj","*.cab","*.lzh","*.docm","*.xlsm","*.pptm","*.dotm","*.xltm","*.xlam","*.ppam","*.xlsb"] {
    reject "550 5.7.1 Attachment type not allowed. Please send as .docx, .xlsx or PDF.";
  }
}