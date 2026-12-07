"""Build a broad noun pool from Chinese Open Wordnet and jieba's word list.

The generated answerbank.json is shipped with the game. This script is only
needed to rebuild that file; see README for data sources.
"""
import json
import os
import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parent
database = Path(os.environ.get('WN_DATA_DIR', root / '.wn_data')) / 'wn.db'
connection = sqlite3.connect(database)
lexicon_id = connection.execute("SELECT rowid FROM lexicons WHERE id = 'cow'").fetchone()
if not lexicon_id:
    raise RuntimeError('Chinese Open Wordnet 1.1 is missing from wn.db')
nouns = {row[0] for row in connection.execute('''
    SELECT DISTINCT f.form FROM forms f
    JOIN entries e ON e.rowid = f.entry_rowid
    WHERE f.lexicon_rowid = ? AND e.pos = 'n'
''', (lexicon_id[0],)) if 2 <= len(row[0]) <= 3 and all('㐀' <= char <= '鿿' for char in row[0])}

frequency = {}
for line in (root / '.source-data' / 'jieba-dict.txt').open(encoding='utf-8'):
    parts = line.split()
    if len(parts) < 3 or not (2 <= len(parts[0]) <= 3) or not all(
            '㐀' <= char <= '鿿' for char in parts[0]):
        continue
    if parts[2] == 'n':
        frequency[parts[0]] = int(parts[1])

words = [word for word, count in frequency.items() if count >= 800 or
         (word in nouns and count >= 150)]
words.sort(key=lambda word: (-frequency[word], word))
(root / 'answerbank.json').write_text(json.dumps({
    'source': 'Chinese Open Wordnet 1.1 + jieba dictionary',
    'minimumJiebaFrequency': 150,
    'unverifiedNounMinimumFrequency': 800,
    'words': words
}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
print(len(words), 'answer words')
