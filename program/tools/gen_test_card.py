#!/usr/bin/env python3
"""Generate a synthetic 1024-bit e=3 RSA 'card' key for the vault e2e test. No real card data.
Usage: gen_test_card.py out.json"""
import json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
import gen_vectors as g
n, d = g.keygen(1024)
json.dump({"n": format(n, "x"), "d": format(d, "x")}, open(sys.argv[1], "w"))
print("wrote", sys.argv[1])
